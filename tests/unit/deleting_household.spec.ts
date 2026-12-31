import Account from '#models/account'
import Attachment from '#models/attachment'
import Household from '#models/household'
import Invitation from '#models/invitation'
import LimitCheck from '#models/limit_check'
import Notification from '#models/notification'
import PushDelivery from '#models/push_delivery'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { Disk } from '@adonisjs/drive'
import app from '@adonisjs/core/services/app'
import { updateAccount } from '#services/accounts/account_service'
import { laterWorkSettled } from '#services/system/after_answer_service'
import { openFile } from '#services/attachments/attachment_store_service'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { beforeDeleting, deleteHousehold } from '#services/households/household_deletion_service'
import { createHousehold, findMember, MAX_HOUSEHOLDS } from '#services/households/household_service'
import type { Member } from '#services/households/member'
import { answerInvitation, invitationsFor } from '#services/households/invitation_service'
import { notifyInvited } from '#services/households/invitation_alert_service'
import { leaveHousehold } from '#services/households/leaving_service'
import { createEntry } from '#services/ledger/ledger_service'
import { MAX_AMOUNT } from '#utils/money'
import { runLimitCheck } from '#services/planning/limit_check_service'
import { listNotifications } from '#services/alerts/notification_service'
import { startPushes } from '#services/alerts/push_delivery_service'
import { runReminders } from '#services/planning/reminder_service'
import { today } from '#utils/dates'
import { family, move, spend } from '#tests/helpers/former_member'
import { fillHousehold, MARK } from '#tests/helpers/full_household'
import { balancesOf, everyRow, leftFamily, totalsOf } from '#tests/helpers/household_to_delete'
import { createOtherHousehold, createPerson, enter, leave } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, memberIn } from '#tests/helpers/invitations'
import { cardFields, createAccount, createCategory, insertEntry } from '#tests/helpers/ledger'
import { forgetMails } from '#tests/helpers/mail'
import { fakePushService } from '#tests/helpers/push'
import { rm } from 'node:fs/promises'

/** What the service says, and next to which field */
async function refusal(work: () => Promise<unknown>) {
  try {
    await work()
  } catch (error) {
    const { name, field, message } = error as Error & { field: string }
    if (!['HouseholdException', 'InvitationException', 'AccountException'].includes(name))
      throw error
    return [field, message]
  }
  throw new Error('Expected a refusal')
}

const HAS_MEMBERS = [
  'household',
  'There are other members in this household. Remove them first, or pass it on to one of them',
]
const NOT_OWNER = ['household', 'Only the owner of this household can delete it']
const WRONG_NAME = ['name', 'This is not the name of the household']

const isThere = async ({ id }: { id: number }) => (await Household.find(id)) !== null

/** The rows of each table that belong to a household, as a condition on "t" */
const entries = 'select id from transactions where household_id = :id'
const categories = 'select id from categories where household_id = :id'
const alerts = `select id from notifications where household_id = :id
  or invitation_id in (select id from invitations where household_id = :id)`
const own = 't.household_id = :id'
const GOES: Record<string, string> = {
  households: 't.id = :id',
  household_members: own,
  invitations: own,
  account_permissions: own,
  categories: own,
  category_limits: `t.category_id in (${categories})`,
  budgets: `t.category_id in (${categories})`,
  transactions: own,
  attachments: `t.transaction_id in (${entries})`,
  limit_checks: `t.transaction_id in (${entries})`,
  loans: own,
  loan_shares: own,
  scheduled_items: own,
  scheduled_payments: own,
  reminder_days: own,
  notifications: `t.id in (${alerts})`,
  notification_recipients: `t.notification_id in (${alerts})`,
  push_deliveries: `t.notification_id in (${alerts})`,
}

/** Tables without rows of a household, each with the reason */
const STAYS: Record<string, string> = {
  users: 'People stay. The household is closed for whoever has it open',
  accounts: 'They belong to a person. The opening balance of former members changes',
  savings_targets: 'They belong to a person',
  onesignal_removals: 'Addresses of deleted logins',
  push_subscriptions: 'They belong to a person',
  email_tokens: 'They belong to a person',
  remember_me_tokens: 'They belong to a person',
  adonis_schema: 'Lucid keeps the names of the migrations here',
  adonis_schema_versions: 'Lucid keeps the version of its own tables here',
}

test.group('Deleting a household', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    forgetMails()
    await limiter.clear(['memory'])
    return async () => {
      await invitationsSettled()
      await rm(attachmentsPath(), { recursive: true, force: true })
    }
  })

  test('only its owner can, once nobody else is in it', async ({ assert }) => {
    const { household, asAnn, asBen, asCat } = await family()
    const remove = (member: Member) => () => deleteHousehold('Family', member)

    assert.deepEqual(await refusal(remove(asBen)), NOT_OWNER)
    assert.deepEqual(await refusal(remove(asAnn)), HAS_MEMBERS)
    await leave(asBen)
    assert.deepEqual(await refusal(remove(asAnn)), HAS_MEMBERS)
    await leave(asCat)
    // Someone who has left is a stranger, whatever they type
    assert.deepEqual(await refusal(remove(asBen)), NOT_OWNER)
    assert.isTrue(await isThere(household))

    const deleted = await remove(asAnn)()
    assert.equal(deleted?.name, 'Family')
    assert.isFalse(await isThere(household))
    assert.isNull(await remove(asAnn)())
  })

  test('the name has to be the right one, as people see it', async ({ assert }) => {
    // A letter that keyboards write in two ways, and spaces that a browser shows as one
    const written = 'Our  Home \u09b0\u09be\u09df'
    const { household, owner } = await createOtherHousehold(written)
    const member = memberIn(owner, household)

    for (const name of ['', 'Our', 'Our Home', 'OurHome \u09b0\u09be\u09df', 'Other']) {
      assert.deepEqual(await refusal(() => deleteHousehold(name, member)), WRONG_NAME, name)
    }
    assert.isTrue(await isThere(household))
    await deleteHousehold(' our home \u09b0\u09be\u09af\u09bc ', member)
    assert.isFalse(await isThere(household))
  })

  test('an owner who is alone is told to delete it instead of leaving', async ({ assert }) => {
    const { asAnn, asBen, asCat } = await family()
    const leaving = () => refusal(() => leaveHousehold(asAnn))
    const passOn = [
      'household',
      'You own this household, so you cannot leave it. Pass it on to another member first',
    ]
    assert.deepEqual(await leaving(), passOn)
    await leave(asBen)
    assert.deepEqual(await leaving(), passOn)
    await leave(asCat)
    assert.deepEqual(await leaving(), [
      'household',
      'You are the only member of this household, so you cannot leave it. You can delete it instead',
    ])
  })

  test('changes no balance of a former member, and those of the owner as shown', async ({
    assert,
  }) => {
    const home = await leftFamily()
    const { ann, ben, cat, asAnn, ofFormer, ofAnn, annSpare, office } = home
    const former = await balancesOf(ofFormer)
    const formerTotals = await totalsOf([ben, cat])
    const before = await balancesOf(ofAnn)
    const [annBefore] = await totalsOf([ann])
    // By hand from "leftFamily", so that this is not only the code against itself
    assert.deepEqual(former, {
      'Ben bank': 50_000 - 300 - 110 + 900 + 40 - 30 + 60 - 1_000 + 25 - 640,
      'Ben cash': -510 + 35,
      'Cat wallet': 510 - 25 + 70 + 800 - 300 - 90 - 15 - 35 - 5,
      'Cat card': -400 + 130 - 45 - 999,
      'Cat old': 0,
    })

    const shown = (await beforeDeleting(asAnn))!
    await deleteHousehold('Family', asAnn)

    assert.deepEqual(await balancesOf(ofFormer), former)
    assert.deepEqual(await totalsOf([ben, cat]), formerTotals)
    const after = await balancesOf(ofAnn)
    // Only the opening balance and the entry in the office are left
    assert.deepEqual(after, {
      'Ann bank': 90_000 - 11,
      'Ann card': -1_500,
      'Ann cash': 2_000,
      'Ann spare': 77,
    })
    assert.deepEqual(
      shown.accounts.map(({ name, balance, balanceAfter }) => [name, balance, balanceAfter]),
      ofAnn
        .filter(({ id }) => id !== annSpare.id)
        .map(({ name }) => [name, before[name], after[name]])
    )
    const [annAfter] = await totalsOf([ann])
    assert.notDeepEqual(annAfter, annBefore)

    // The entries elsewhere are all still there
    assert.lengthOf(await Transaction.query().where('householdId', office.id), 5)
    assert.lengthOf(await Transaction.all(), 5)
  })

  test('the same accounts keep their balances when a second one is deleted', async ({ assert }) => {
    const home = await leftFamily()
    const { ann, ben, cat, asAnn, office, boss, ofFormer, ofAnn } = home
    const former = await balancesOf(ofFormer)
    await deleteHousehold('Family', asAnn)
    const all = await balancesOf([...ofFormer, ...ofAnn])

    for (const person of [ann, ben, cat]) await leave(memberIn(person, office))
    await deleteHousehold('Office', memberIn(boss, office))

    assert.deepEqual(await balancesOf([...ofFormer, ...ofAnn]), all)
    assert.containsSubset(all, former)
    assert.lengthOf(await Transaction.all(), 0)
    // So everything is in the opening balances now
    for (const { id, name } of [...ofFormer, ...ofAnn]) {
      const { openingBalance } = await Account.findOrFail(id)
      assert.equal(openingBalance, all[name], name)
    }
  })

  test('keeps balances that are beyond the largest amount, either way', async ({ assert }) => {
    const { household, asAnn, asBen, asCat, benBank, benCash, food } = await family()
    const card = await createAccount({ ...cardFields, userId: asBen.id, name: 'Ben card' })
    for (let time = 0; time < 3; time++) {
      const large = { amount: MAX_AMOUNT, date: today(), createdBy: asBen.id }
      const rows = [
        { type: 'expense', fromAccountId: card.id, categoryId: food.id },
        { type: 'transfer', fromAccountId: benCash.id, toAccountId: benBank.id },
      ] as const
      for (const row of rows) {
        await insertEntry({ ...large, ...row, householdId: household.id })
      }
    }
    await leave(asBen)
    await leave(asCat)
    const accounts = [benBank, benCash, card]
    const before = await balancesOf(accounts)
    assert.isBelow(before['Ben card'], -2 * MAX_AMOUNT)

    await deleteHousehold('Family', asAnn)
    assert.deepEqual(await balancesOf(accounts), before)
  })

  test('tells nobody but an owner who is alone what goes', async ({ assert }) => {
    const { asAnn, asBen, asCat, annBank } = await family()
    for (const member of [asAnn, asBen]) assert.isNull(await beforeDeleting(member))
    await leave(asBen)
    assert.isNull(await beforeDeleting(asAnn))
    await leave(asCat)

    assert.isNull(await beforeDeleting(asBen))
    assert.deepEqual(await beforeDeleting(asAnn), {
      accounts: [
        {
          ...{ id: annBank.id, name: 'Ann bank', type: 'bank', archived: false },
          ...{ balance: 90_000 - 200 - 40 + 30 - 1_000 + 70, balanceAfter: 90_000 },
        },
      ],
      // Five entries, a loan with an entry, and two repayments. Not the income and
      // the loan of Ben
      ...{ entries: 8, files: 0 },
    })
  })

  test('says nothing of entries and files that the owner cannot see', async ({ assert }) => {
    const { asAnn, asBen, asCat, ben, benBank, benCash, paidByBen } = await family()
    const hidden = await createEntry(move(benBank, benCash, 500), asBen)
    for (const [index, { id }] of [paidByBen, hidden, hidden].entries()) {
      await Attachment.create({
        ...{ transactionId: id, originalName: 'a.pdf', mimeType: 'application/pdf', size: 1 },
        ...{ storagePath: `not-there-${index}`, uploadedBy: ben.id },
      })
    }
    await leave(asBen)
    await leave(asCat)

    const shown = (await beforeDeleting(asAnn))!
    assert.deepEqual([shown.entries, shown.files], [8, 1])
  })

  test('shows an archived account, which gets a balance by it', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Home')
    const member = memberIn(owner, household)
    const food = await createCategory({ householdId: household.id })
    const old = await createAccount({ userId: owner.id, name: 'Old', openingBalance: 50 })
    await createEntry(spend(old, food, 50), member)
    await old.merge({ archivedAt: DateTime.now() }).save()

    const shown = await beforeDeleting(member)
    const { id } = old
    assert.deepEqual(shown!.accounts, [
      { id, name: 'Old', type: 'bank', archived: true, balance: 0, balanceAfter: 50 },
    ])
  })

  test('everything in it goes, and nothing else changes', async ({ assert, cleanup }) => {
    const push = await fakePushService(cleanup)
    const full = async (marked: boolean) => {
      const owner = await createPerson({ household: null })
      const household = await createHousehold({ name: marked ? MARK : 'Home' }, owner)
      await push.device().saveFor(owner)
      const ids = await fillHousehold({ household, owner, recorder: owner, marked })
      return { owner, household, ids }
    }
    const other = await full(true)
    const { owner, household, ids } = await full(false)
    await leave({ id: ids.relative, householdId: household.id })
    await owner.refresh()
    assert.equal(owner.currentHouseholdId, household.id)

    const rowsOf = async ({ id }: Household, table: string) => {
      const { rows } = await db.rawQuery(
        `select to_jsonb(t) as row from ${table} t where ${GOES[table]} order by t::text`,
        { id }
      )
      return rows.map(({ row }: { row: object }) => row) as object[]
    }
    const before = await everyRow()
    const problems = Object.keys(before)
      .filter((table) => !GOES[table] && !STAYS[table])
      .map((table) => `${table} is new. Say in GOES or STAYS what happens to its rows`)
    assert.deepEqual(problems, [])
    const expected = { ...before }
    const files = await Attachment.query().orderBy('id')
    for (const table of Object.keys(GOES)) {
      const goes = await rowsOf(household, table)
      const texts = new Set(goes.map((row) => JSON.stringify(row)))
      // Rights end with the memberships, so a household that can be deleted has none
      if (table !== 'account_permissions') assert.isNotEmpty(goes, table)
      assert.isNotEmpty(await rowsOf(other.household, table), table)
      expected[table] = before[table].filter((row) => !texts.has(JSON.stringify(row)))
      assert.lengthOf(expected[table], before[table].length - goes.length, table)
    }
    const formerAccount = await Account.findOrFail(ids.formerAccount)
    const balance = await balancesOf([formerAccount])

    await deleteHousehold('Home', { id: owner.id, householdId: household.id })
    await laterWorkSettled()

    const after = await everyRow()
    const changed = (table: string, id: number) => {
      const find = (all: typeof before) => all[table].find((row) => row.id === id)!
      return [find(expected), find(after)]
    }
    const [userBefore, userAfter] = changed('users', owner.id)
    assert.deepEqual(userAfter, { ...userBefore, current_household_id: null })
    const [accountBefore, accountAfter] = changed('accounts', ids.formerAccount)
    assert.notEqual(accountAfter.opening_balance, accountBefore.opening_balance)
    assert.deepEqual(await balancesOf([formerAccount]), balance)
    Object.assign(userBefore, userAfter)
    accountBefore.opening_balance = accountAfter.opening_balance
    accountBefore.updated_at = accountAfter.updated_at
    const sorted = (rows: object[]) => rows.map((row) => JSON.stringify(row)).sort()
    for (const table of Object.keys(before)) {
      assert.deepEqual(sorted(after[table]), sorted(expected[table]), table)
    }

    // Its files are gone from the store, and those of the other one are not
    const left = await Attachment.query()
    const leftIds = left.map(({ id }) => id)
    assert.lengthOf(files, 6)
    for (const { id, storagePath } of files) {
      const file = await openFile(storagePath)
      assert.equal(file !== null, leftIds.includes(id))
      file?.stream.destroy()
    }
  })

  test('a file that cannot be removed does not bring it back', async ({ assert, cleanup }) => {
    const owner = await createPerson({ household: null })
    const household = await createHousehold({ name: 'Home' }, owner)
    const ids = await fillHousehold({ household, owner, recorder: owner, marked: false })
    await leave({ id: ids.relative, householdId: household.id })
    const [{ storagePath }] = await Attachment.all()
    const disk = await app.container.make(Disk)
    const remove = disk.delete
    let asked = 0
    disk.delete = async () => {
      asked++
      throw new Error('Not today')
    }
    cleanup(() => {
      disk.delete = remove
    })

    await deleteHousehold('Home', { id: owner.id, householdId: household.id })
    await laterWorkSettled()

    assert.equal(asked, 3)
    assert.isFalse(await isThere(household))
    const file = await openFile(storagePath)
    assert.isNotNull(file)
    file!.stream.destroy()
  })

  test('another household opens, or none, and it no longer counts', async ({ assert }) => {
    const person = await createPerson({ household: null })
    const made = []
    for (let number = 1; number <= MAX_HOUSEHOLDS; number++) {
      made.push(await createHousehold({ name: `Home ${number}` }, person))
    }
    const create = () => createHousehold({ name: 'One more' }, person)
    const [field] = await refusal(create)
    assert.equal(field, 'household')

    const last = made.pop()!
    await deleteHousehold(last.name, memberIn(person, last))
    await person.refresh()
    assert.isNull(person.currentHouseholdId)
    assert.deepEqual(await findMember(person), memberIn(person, made[0]))
    made.push(await create())

    for (const household of made) await deleteHousehold(household.name, memberIn(person, household))
    assert.isNull(await findMember(person))
  })

  test('an open invitation to it is like one that never was', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Home')
    const guest = await createPerson({ household: null, email: 'guest@example.com' })
    const invitation = await inviteTo(household, guest.email)
    const notified = async () => {
      const { pagination } = await listNotifications(guest)
      return pagination.total
    }
    assert.equal(await notified(), 1)

    await deleteHousehold('Home', memberIn(owner, household))

    const missing = await refusal(() => answerInvitation(2_000_000_000, 'accepted', guest))
    for (const answer of ['accepted', 'declined'] as const) {
      assert.deepEqual(await refusal(() => answerInvitation(invitation.id, answer, guest)), missing)
    }
    assert.isEmpty(await invitationsFor(guest))
    assert.isNull(await Invitation.find(invitation.id))
    assert.equal(await notified(), 0)
    // The worker may still have its id from before
    await notifyInvited(invitation.id)
    assert.lengthOf(await Notification.all(), 0)
  })

  test('the worker passes over what is gone', async ({ assert, cleanup }) => {
    const push = await fakePushService(cleanup)
    const { household, asAnn, asBen, asCat, ann, annBank, food } = await family()
    const device = push.device()
    await device.saveFor(ann)
    await leave(asBen)
    await leave(asCat)
    const morning = new Date(`${today()}T06:00:00Z`)
    const reminders = await runReminders(morning)
    assert.isNotEmpty(reminders)
    await createEntry(spend(annBank, food, 5), asAnn)
    const checks = await LimitCheck.query().whereNull('doneAt')
    assert.isNotEmpty(checks)
    const requests = device.requests().length
    await PushDelivery.query().update({ nextAttemptAt: DateTime.now().minus({ minutes: 1 }) })

    await deleteHousehold('Family', asAnn)

    for (const { id } of checks) assert.isEmpty(await runLimitCheck(id))
    await startPushes()
    assert.isEmpty(await runReminders(morning))
    assert.lengthOf(device.requests(), requests)
    assert.isFalse(await isThere(household))
  })

  test('a form from before it cannot undo what was added to an account', async ({ assert }) => {
    const { asAnn, asBen, asCat, benBank, ben } = await family()
    const { household: office } = await createOtherHousehold('Office')
    await leave(asBen)
    await leave(asCat)
    await enter(ben, office)
    const there = memberIn(ben, office)
    const openingWas = benBank.openingBalance
    await deleteHousehold('Family', asAnn)
    const before = await balancesOf([benBank])

    // Only the name was changed in it
    await updateAccount(benBank.id, { name: 'New', openingBalance: openingWas, openingWas }, there)
    assert.deepEqual(await balancesOf([benBank]), before)
    // The figure too, for what it was then
    const [field, message] = await refusal(() =>
      updateAccount(benBank.id, { name: 'Newer', openingBalance: 7, openingWas }, there)
    )
    assert.equal(field, 'account')
    assert.match(message, /^The opening balance has changed since you opened this/)
    assert.deepEqual(await balancesOf([benBank]), before)

    const { openingBalance: now } = await Account.findOrFail(benBank.id)
    await updateAccount(benBank.id, { name: 'New', openingBalance: 7, openingWas: now }, there)
    const changed = await Account.findOrFail(benBank.id)
    assert.deepEqual([changed.name, changed.openingBalance], ['New', 7])
  })
})
