import Account from '#models/account'
import Attachment from '#models/attachment'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Invitation from '#models/invitation'
import Loan from '#models/loan'
import LoanShare from '#models/loan_share'
import Notification from '#models/notification'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import User from '#models/user'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { rm } from 'node:fs/promises'
import { changeableEntries } from '#services/access/account_access_service'
import { canSeeEntry } from '#services/access/visibility_service'
import { loadDetails } from '#services/ledger/entry_details_service'
import { lostRepayments } from '#services/access/departure_service'
import { alertBody, alertTitle } from '#shared/alert_text'
import { laterWorkSettled } from '#services/system/after_answer_service'
import { openFile } from '#services/attachments/attachment_store_service'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { setSavingsTarget } from '#services/planning/budget_service'
import { beforeDeletingLogin, deleteLogin } from '#services/workflows/login_deletion_service'
import { issueToken } from '#services/auth/email_token_service'
import { createHousehold, joinHousehold } from '#services/households/household_service'
import type { Member } from '#services/members/member'
import {
  answerInvitation,
  cancelInvitation,
  DELETED_NAME,
  invitationsFor,
  invitationsOf,
  invite,
} from '#services/households/invitation_service'
import { createEntry } from '#services/ledger/ledger_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import { addRepayment, createLoan, deleteLostRepayment } from '#services/loans/loan_service'
import { findLoan, listLoans } from '#services/loans/loan_query_service'
import { FAILURES_PER_EMAIL_AND_IP, throttleLogin } from '#services/auth/login_throttle_service'
import { errors as authErrors } from '@adonisjs/auth'
import { alertMessages, listNotifications } from '#services/alerts/notification_service'
import { createScheduledItem } from '#services/planning/scheduled_item_service'
import { registerUser } from '#services/workflows/registration_service'
import { benEverywhere, figuresOf, giveFile, placesOf } from '#tests/helpers/deleted_login'
import {
  costing,
  earn,
  family,
  lending,
  move,
  PRIVATE,
  repaying,
  sharing,
  spend,
} from '#tests/helpers/former_member'
import { fillHousehold } from '#tests/helpers/full_household'
import { balancesOf, everyRow, totalsOf } from '#tests/helpers/household_to_delete'
import { createOtherHousehold, createPerson, enter, leave } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, memberIn, ownerOf } from '#tests/helpers/invitations'
import { createAccount, createCategory, giveAccess } from '#tests/helpers/ledger'
import { forgetMails } from '#tests/helpers/mail'
import { fakePushService } from '#tests/helpers/push'

const IP = '203.0.113.77'
const remove = (person: User) => deleteLogin(person, 'password', IP)

/** What it says, and the name of the error */
async function refusal(work: () => Promise<unknown>) {
  try {
    await work()
  } catch (error) {
    const { name, message } = error as Error
    return [name, message]
  }
  throw new Error('Expected a refusal')
}

const idsOf = (rows: { id: number }[]) => rows.map(({ id }) => id).sort((a, b) => a - b)
/** What someone reads in their notifications */
async function told({ id: userId }: User) {
  const { items } = await listNotifications({ id: userId })
  const alerts = await alertMessages(items.map(({ notification }) => ({ notification, userId })))
  return alerts.map((alert) => [alertTitle(alert), alertBody(alert)])
}
const left = async (model: typeof Transaction | typeof Loan) => idsOf(await model.all())

test.group('Deleting a login', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    forgetMails()
    await limiter.clear(['memory'])
    return async () => {
      await invitationsSettled()
      await rm(attachmentsPath(), { recursive: true, force: true })
    }
  })

  test('deletes the households where they are alone, and leaves the others', async ({ assert }) => {
    const { ben, household, alone, office, past } = await benEverywhere()

    assert.isTrue(await remove(ben))

    assert.isNull(await Household.find(alone.id))
    for (const { id } of [household, office, past]) assert.exists(await Household.find(id))
    const memberships = await HouseholdMember.query().where('userId', ben.id)
    assert.lengthOf(memberships, 3)
    assert.isTrue(memberships.every(({ leftAt }) => leftAt !== null))
    assert.lengthOf(await db.from('account_permissions').where('user_id', ben.id), 0)
    assert.lengthOf(await db.from('account_permissions').where('owner_id', ben.id), 0)
  })

  test('deletes what only they could see, on accounts of theirs only', async ({ assert }) => {
    const home = await benEverywhere()
    const { ben, toCat, worked, eaten, toCatBefore, paidByBen, paidLastMonth, forBen } = home
    const { toBen, fromBen, repaidToBen, repaidToAnn, loan } = home
    const opening = await Transaction.query().where({ loanId: loan.id }).orderBy('id').firstOrFail()
    for (const [index, { id }] of [home.hidden, home.lonely, toCat, paidByBen].entries()) {
      await giveFile(id, ben, `place-${index}`)
    }

    await remove(ben)

    const stays = [
      ...[toCat, worked, eaten, toCatBefore, paidByBen, paidLastMonth, forBen, toBen, fromBen],
      ...[opening, repaidToBen, repaidToAnn],
    ]
    assert.deepEqual(await left(Transaction), idsOf(stays))
    // Those of Ben go, on his accounts or on none, and in the household he had left
    assert.deepEqual(await left(Loan), [loan.id])
    const files = await Attachment.query().orderBy('id')
    assert.deepEqual(
      files.map(({ storagePath }) => storagePath),
      ['place-2', 'place-3']
    )
  })

  test('no balance of anybody else changes, and no figure of a past month', async ({ assert }) => {
    const home = await benEverywhere()
    const { ann, cat, boss, host, ben, asBen, asWorker, annBank, catWallet, asCat, others } = home
    const people = [ann, cat, boss, host]
    const balances = await balancesOf([annBank, catWallet])
    const totals = await totalsOf(people)
    // Cat never had a right on an account of Ben, so for her nothing at all changes, but
    // that he is a former member now
    const catBefore = await figuresOf(asCat)

    // Leaving alone takes the income on his accounts from who could view them
    const client = await db.transaction()
    for (const member of [asBen, asWorker]) await leave(member, { client })
    const figures = []
    for (const member of others) figures.push(await figuresOf(member))
    const loans = []
    for (const member of others) loans.push(await listLoans(member))
    await client.rollback()

    await remove(ben)

    assert.deepEqual(await balancesOf([annBank, catWallet]), balances)
    assert.deepEqual(await totalsOf(people), totals)
    for (const [index, member] of others.entries()) {
      assert.deepEqual(await figuresOf(member), figures[index], `figures ${index}`)
      const now = await listLoans(member)
      assert.deepEqual(
        now.map(({ loan, outstanding }) => [loan.id, outstanding]),
        loans[index].map(({ loan, outstanding }) => [loan.id, outstanding])
      )
    }
    const former = (all: typeof catBefore) =>
      all.map(({ whoPaid, ...rest }) => ({
        ...rest,
        whoPaid: whoPaid.map((one) => ({ ...one, former: one.former || one.id === ben.id })),
      }))
    assert.deepEqual(await figuresOf(asCat), former(catBefore))
    // By hand from "family", so that this is not only the code against itself
    const [, thisMonth] = await figuresOf(asCat)
    const his = thisMonth.whoPaid.find(({ id }) => id === ben.id)!
    assert.deepInclude(his, { household: 300, personal: 0, total: 300, spentOnThem: 200 })
  })

  test('an account of a former member on either side keeps an entry', async ({ assert }) => {
    const { ben, cat, asBen, asCat, benCash } = await family()
    const wallet = await createAccount({ userId: cat.id, name: 'Wallet', type: 'wallet' })
    const both = [
      await createEntry(move(benCash, wallet, 9), asBen),
      await createEntry(move(wallet, benCash, 4), asCat),
    ]
    await leave(asCat)
    const before = await balancesOf([wallet])

    await remove(ben)

    assert.deepEqual(await balancesOf([wallet]), before)
    assert.equal(before.Wallet, 5)
    for (const { id } of both) assert.exists(await Transaction.find(id))
  })

  test('what was between two people goes with the second login', async ({ assert }) => {
    const { ben, cat, asBen, asCat, asAnn, annBank, benCash, benBank, food } = await family()
    const wallet = await createAccount({ userId: cat.id, name: 'Wallet', type: 'wallet' })
    await giveAccess(benCash, cat, { view: true, spend: true, manage: false })
    const between = [
      await createEntry({ ...move(benCash, wallet, 9), note: 'Private' }, asBen),
      await createEntry(move(wallet, benCash, 4), asCat),
    ]
    await giveFile(between[0].id, ben, 'between')
    // Added by one, and repaid on an account of the other
    const { loan } = await createLoan(lending(null, 'Old friend'), asCat)
    await addRepayment(loan.id, repaying(benCash, 100), asCat)
    // What Ann has something to do with
    const kept = [
      await createEntry(move(benBank, wallet, 1), asAnn),
      await createEntry(move(annBank, wallet, 2), asAnn),
      await createEntry(spend(benCash, food, 3), asCat),
    ]
    const before = await balancesOf([annBank])

    await remove(cat)
    for (const { id } of [...between, ...kept]) assert.exists(await Transaction.find(id))
    assert.exists(await Loan.find(loan.id))
    await remove(ben)

    for (const { id } of between) assert.isNull(await Transaction.find(id))
    assert.isNull(await Attachment.findBy('storagePath', 'between'))
    assert.isNull(await Loan.find(loan.id))
    assert.lengthOf(await Transaction.query().where('loanId', loan.id), 0)
    for (const { id } of kept) assert.exists(await Transaction.find(id))
    assert.deepEqual(await balancesOf([annBank]), before)
    for (const { id } of [ben, cat]) {
      const accounts = await Account.query().where('userId', id)
      assert.isTrue(accounts.every(({ openingBalance }) => openingBalance === 0))
    }
  })

  test('what a current member recorded on their accounts stays', async ({ assert }) => {
    const { ben, cat, asAnn, asCat, benBank, benCash, salary } = await family()
    await giveAccess(benCash, cat, { view: true, spend: true, manage: false })
    const byAnn = await createEntry(move(benBank, benCash, 5), asAnn)
    const earnedByAnn = await createEntry(earn(benBank, salary, 6), asAnn)
    const byCat = await createEntry(earn(benCash, salary, 7), asCat)
    await leave(asCat)

    await remove(ben)

    assert.exists(await Transaction.find(byAnn.id))
    assert.exists(await Transaction.find(earnedByAnn.id))
    // Cat has left, so nobody in the household could see this one
    assert.isNull(await Transaction.find(byCat.id))
    assert.isTrue(await canSeeEntry(asAnn, byAnn))
  })

  test('a loan goes or stays with all its entries', async ({ assert }) => {
    const { ben, cat, asAnn, asBen, asCat, benBank, benCash, annBank } = await family()
    const all = { view: true, spend: true, manage: true }
    await giveAccess(benCash, cat, all)
    const add = async (...input: Parameters<typeof createLoan>) => {
      const { loan } = await createLoan(...input)
      return loan
    }
    const repaid = await add(lending(benBank, 'Repaid to Ann'), asBen)
    await addRepayment(repaid.id, repaying(annBank, 100), asBen)
    const onlyHis = await add(lending(benBank, 'Only his'), asBen)
    await addRepayment(onlyHis.id, repaying(benCash, 100), asBen)
    const annsOwn = await add(lending(benBank, 'Added by Ann'), asAnn)
    const ofCat = await add(lending(benCash, 'Added by Cat'), asCat)
    const oldOfCat = await add(lending(null, 'Old one of Cat'), asCat)
    await leave(asCat)
    const outstanding = async () => {
      const loans = await listLoans(asAnn)
      return loans.map((one) => [one.loan.id, one.outstanding])
    }
    // Leaving alone hides those on his accounts from Ann, who could view them
    const client = await db.transaction()
    await leave(asBen, { client })
    const before = await outstanding()
    await client.rollback()

    await remove(ben)

    const loans = await left(Loan)
    for (const { id } of [repaid, annsOwn, oldOfCat]) assert.include(loans, id)
    for (const { id } of [onlyHis, ofCat]) assert.notInclude(loans, id)
    assert.lengthOf(await Transaction.query().where('loanId', repaid.id), 2)
    assert.deepEqual(await outstanding(), before)
  })

  test('scheduled costs stay, without them', async ({ assert }) => {
    const { ben, rent, gym, water, household, asBen, food, benBank } = await family()
    const own = await createScheduledItem(costing('Own', food, benBank, ben.id), asBen)

    await remove(ben)

    const costs = await ScheduledItem.query().where('householdId', household.id).orderBy('id')
    assert.deepEqual(idsOf(costs), idsOf([rent, gym, water, own]))
    assert.isTrue(costs.every((cost) => cost.personalForId === null))
    assert.isTrue(costs.every((cost) => cost.accountOwnerId !== ben.id))
  })

  test('leaves "Deleted person", and accounts that say nothing', async ({ assert }) => {
    const { ben, benBank } = await benEverywhere()
    const card = await createAccount({
      ...{ userId: ben.id, name: 'Gold card', type: 'card', creditLimit: 900_00 },
      ...{ statementDay: 7, dueDay: 21, openingBalance: -50 },
    })

    await remove(ben)

    const row = await db.from('users').where('id', ben.id).firstOrFail()
    assert.containsSubset(row, {
      ...{ full_name: DELETED_NAME, email: null, email_verified_at: null },
      ...{ current_household_id: null, password: '!' },
    })
    assert.isNotNull(row.deleted_at)
    const accounts = await Account.query().where('userId', ben.id)
    for (const account of accounts) {
      assert.equal(account.name, 'Account')
      assert.equal(account.openingBalance, 0)
      assert.isNotNull(account.archivedAt)
    }
    const { creditLimit, statementDay, dueDay } = await Account.findOrFail(card.id)
    assert.deepEqual([creditLimit, statementDay, dueDay], [0, 1, 1])
    assert.include(idsOf(accounts), benBank.id)
  })

  test('PostgreSQL keeps it that way', async ({ assert }) => {
    const { ben } = await family()
    const { household: office } = await createOtherHousehold('Office')
    await remove(ben)

    const attempt = (sql: string, ...values: unknown[]) =>
      db.transaction((client) => client.rawQuery(sql, values as any[]))
    const now = new Date()
    for (const [sql, ...values] of [
      ["update users set full_name = 'Ben' where id = ?", ben.id],
      ["update users set email = 'a@example.com', deleted_at = null where id = ?", ben.id],
      [
        'insert into savings_targets (user_id, amount, created_at) values (?, 5, ?)',
        ...[ben.id, now],
      ],
      [
        `insert into accounts (user_id, name, type, opening_balance, created_at)
          values (?, 'New', 'bank', 0, ?)`,
        ...[ben.id, now],
      ],
      [
        'insert into household_members (household_id, user_id, created_at) values (?, ?, ?)',
        ...[office.id, ben.id, now],
      ],
    ] as const) {
      await assert.rejects(() => attempt(sql, ...values), /This person has deleted their login/)
    }
  })

  test('every table that names people is known here', async ({ assert }) => {
    const { rows } = await db.rawQuery<{ rows: { column: string; guarded: boolean }[] }>(
      `select c.conrelid::regclass || '.' || a.attname as "column",
          exists (
            select 1 from pg_trigger t where t.tgrelid = c.conrelid
              and t.tgname = c.conrelid::regclass || '_' || a.attname || '_not_deleted'
          ) as guarded
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
        where c.contype = 'f' and c.confrelid = 'users'::regclass order by 1`
    )
    const unguarded = rows.filter(({ guarded }) => !guarded).map(({ column }) => column)
    // Each of these is a member too, whom PostgreSQL checks. For a new column of rows that
    // belong to a person, add a trigger with "refuse_deleted_person", and empty the table
    // in "erasePersonal"
    assert.deepEqual(unguarded, [
      'attachments.uploaded_by',
      'households.owner_id',
      'loans.created_by',
      'notifications.created_by',
      'scheduled_items.created_by',
      'transactions.created_by',
    ])
  })

  test('everything that is only theirs goes', async ({ assert, cleanup }) => {
    const push = await fakePushService(cleanup)
    const { ben, office, household } = await benEverywhere()
    await push.device().saveFor(ben)
    await setSavingsTarget(ben, 700)
    await issueToken(ben, 'reset_password', 1)
    await User.rememberMeTokens.create(ben, '10 days')
    const { email: address } = ben
    const { household: club } = await createOtherHousehold('Club')
    const answered = await createOtherHousehold('Answered')
    const open = await inviteTo(club, ben.email)
    const declined = await inviteTo(answered.household, ben.email)
    await answerInvitation(declined.id, 'declined', ben)
    await invitationsSettled()
    const strangers = await inviteTo(club, 'other@example.com')
    assert.lengthOf(await told(ben), 2)

    await remove(ben)
    await invitationsSettled()

    for (const [table, column] of [
      ['remember_me_tokens', 'tokenable_id'],
      ['email_tokens', 'user_id'],
      ['push_subscriptions', 'user_id'],
      ['savings_targets', 'user_id'],
      ['notification_recipients', 'user_id'],
    ]) {
      assert.lengthOf(await db.from(table).where(column, ben.id), 0, table)
    }
    assert.lengthOf(await db.from('push_deliveries'), 0)
    for (const { id } of [open, strangers]) {
      const now = await Invitation.findOrFail(id)
      assert.equal(now.email, id === open.id ? address : 'other@example.com')
    }
    assert.isNull(await Notification.findBy('kind', 'invited'))
    for (const { id } of [office, household, club]) assert.exists(await Household.find(id))

    // The answer that he gave stays with who had invited him, without him
    const alert = await Notification.findByOrFail('kind', 'invite_declined')
    assert.containsSubset(alert.serialize(), {
      ...{ personName: DELETED_NAME, personEmail: null, invitationId: declined.id },
    })
    assert.deepEqual(await told(answered.owner), [
      ['Invitation to "Answered" declined', 'Deleted person does not want to join.'],
    ])
  })

  test('an invitation from them is still one, without their name', async ({ assert }) => {
    const { ben, ann, household } = await family()
    // Ben invites as the owner, and passes the household on
    await household.merge({ ownerId: ben.id }).save()
    const guest = await createPerson({ household: null })
    const { id } = await inviteTo(household, guest.email)
    await household.merge({ ownerId: ann.id }).save()

    await remove(ben)

    assert.exists(await Invitation.find(id))
    assert.deepEqual(await told(guest), [
      ['Invitation to "Family"', 'Deleted person invites you to share this household.'],
    ])
    assert.lengthOf(await invitationsFor(guest), 1)
  })

  test('whoever invited them sees no difference to an address without an account', async ({
    assert,
  }) => {
    const { ben } = await family()
    const nobody = 'nobody@example.com'
    /** Three households have invited both, and see what became of it */
    const homes: Household[] = []
    for (const state of ['open', 'expired', 'cancelled'] as const) {
      const { household } = await createOtherHousehold(state)
      for (const email of [ben.email, nobody]) {
        const invitation = await inviteTo(household, email)
        if (state === 'cancelled') await cancelInvitation(invitation.id, ownerOf(household))
        if (state === 'expired') {
          await invitation.merge({ expiresAt: ben.createdAt.minus({ days: 1 }) }).save()
        }
      }
      homes.push(household)
    }
    const seen = async () => {
      const lists = []
      for (const household of homes) {
        const list = await invitationsOf(ownerOf(household))
        lists.push(list!.map((one) => one.serialize()))
      }
      return lists
    }
    const before = await seen()
    assert.isTrue(before.every((list) => list.length === 2))

    await remove(ben)

    assert.deepEqual(await seen(), before)
    // And hears the same when they invite again
    for (const household of homes) {
      const said = []
      for (const email of [ben.email, nobody]) {
        const again = () => invite(email, ownerOf(household), IP, Promise.resolve())
        said.push(await again().then(() => 'invited', String))
      }
      assert.equal(said[0], said[1], household.name)
    }
  })

  test('an answered invitation loses the address, and no older one comes up', async ({
    assert,
  }) => {
    const { ben, cat } = await family()
    const { email } = ben
    const { household: club } = await createOtherHousehold('Club')
    const owner = ownerOf(club)
    const answer = async (person: User, given: 'accepted' | 'declined') => {
      const invitation = await inviteTo(club, person.email)
      await answerInvitation(invitation.id, given, person)
      return invitation
    }
    const list = async () => {
      const all = await invitationsOf(owner)
      return all!.map((one) => [one.id, one.email, one.outcome])
    }
    const cancelled = await inviteTo(club, email)
    await cancelInvitation(cancelled.id, owner)
    await answer(ben, 'declined')
    const latest = await answer(ben, 'declined')
    const ofCat = await answer(cat, 'declined')

    await remove(ben)

    assert.deepEqual(await list(), [
      [ofCat.id, cat.email, 'declined'],
      [latest.id, DELETED_NAME, 'declined'],
    ])
    assert.deepEqual(await placesOf(email), [])
    // One for each of them, although both are called the same now
    await remove(cat)
    assert.deepEqual(await list(), [
      [ofCat.id, DELETED_NAME, 'declined'],
      [latest.id, DELETED_NAME, 'declined'],
    ])
    // The three answers are still told
    assert.lengthOf(await Notification.query().where('kind', 'invite_declined'), 3)
  })

  test('an answered invitation behind a newer one goes', async ({ assert }) => {
    const { ben } = await family()
    const { household: club } = await createOtherHousehold('Club')
    const declined = await inviteTo(club, ben.email)
    await answerInvitation(declined.id, 'declined', ben)
    const open = await inviteTo(club, ben.email)
    const { email } = ben

    await remove(ben)

    const list = await invitationsOf(ownerOf(club))
    assert.deepEqual(
      list!.map((one) => [one.id, one.email]),
      [[open.id, email]]
    )
    assert.isNull(await Invitation.find(declined.id))
  })

  test('nothing in the database has their name or address, but what others typed', async ({
    assert,
    cleanup,
  }) => {
    const push = await fakePushService(cleanup)
    const name = 'Zebulon Quux'
    const email = 'zebulon@secret.example'
    const person = await createPerson({ household: null, fullName: name, email })
    await push.device().saveFor(person)
    // One of everything the app stores, in a household of theirs that others stay in, and
    // in one where they are alone
    const shared = await createHousehold({ name: 'Shared' }, person)
    const { relative, received } = await fillHousehold({
      ...{ household: shared, owner: person, recorder: person, marked: false },
    })
    const own = await createHousehold({ name: `Home of ${name}` }, person)
    const somewhere = await createAccount({ userId: person.id, name: 'Somewhere' })
    const food = await createCategory({ householdId: own.id, name: `Food of ${name}` })
    await createEntry({ ...spend(somewhere, food), note: email }, memberIn(person, own))
    await createAccount({ userId: person.id, name: `${name} savings` })
    // Tells who invited him, with a copy of both. The other one has no answer
    const { household: club, owner } = await createOtherHousehold('Club')
    const { household: team } = await createOtherHousehold('Team')
    const waiting = await inviteTo(team, email)
    const invitation = await inviteTo(club, email)
    await answerInvitation(invitation.id, 'accepted', person)
    await invitationsSettled()
    const invited = await inviteTo(shared, 'guest@example.com')
    const other = await User.findOrFail(relative)
    await shared.merge({ ownerId: other.id }).save()
    const bank = await createAccount({ userId: owner.id, name: 'Bank' })
    await createLoan({ ...lending(bank), person: name, note: email }, memberIn(owner, club))
    const places = [...(await placesOf(name)), ...(await placesOf(email))]
    for (const place of ['users.full_name', 'users.email', 'notifications.person_email']) {
      assert.include(places, place)
    }

    await remove(person)
    await laterWorkSettled()

    assert.deepEqual(await placesOf(name), ['loans.person'])
    // The loan and its entry, and what somebody typed to invite them
    assert.deepEqual(await placesOf(email), [
      ...['invitations.email', 'loans.note', 'transactions.note'],
    ])
    const invitations = await Invitation.query().where({ email })
    assert.deepEqual(idsOf(invitations), [received, waiting.id])
    const noted = await Transaction.query().where('note', email)
    assert.deepEqual(
      noted.map(({ createdBy }) => createdBy),
      [owner.id]
    )
    assert.exists(await Invitation.find(invited.id))
  })

  test('its files are gone from the store, and those of others are not', async ({ assert }) => {
    const owner = await createPerson({ household: null })
    const household = await createHousehold({ name: 'Mine' }, owner)
    const ids = await fillHousehold({ household, owner, recorder: owner, marked: false })
    await leave({ id: ids.relative, householdId: household.id })
    const other = await createPerson({ household: null })
    const theirs = await createHousehold({ name: 'Theirs' }, other)
    await fillHousehold({ household: theirs, owner: other, recorder: other, marked: true })
    const files = await Attachment.all()

    await remove(owner)
    await laterWorkSettled()

    const stays = idsOf(await Attachment.all())
    assert.lengthOf(files, 6)
    assert.lengthOf(stays, 3)
    for (const { id, storagePath } of files) {
      const file = await openFile(storagePath)
      assert.equal(file !== null, stays.includes(id))
      file?.stream.destroy()
    }
  })

  test('is refused for the owner of a household with others, and changes nothing', async ({
    assert,
  }) => {
    const { ann, household } = await family()
    const before = await everyRow()

    assert.deepEqual(await refusal(() => remove(ann)), [
      'HouseholdException',
      'There are other members in "Family", which you own. Pass it on to one of them or remove them first',
    ])

    assert.deepEqual(await everyRow(), before)
    const { blockedBy } = await beforeDeletingLogin(ann)
    assert.deepEqual(blockedBy, [{ id: household.id, name: 'Family' }])
  })

  test('needs the password, and counts wrong ones as failed sign-ins', async ({ assert }) => {
    const { ben } = await family()
    const guess = () => deleteLogin(ben, 'wrong', IP)

    for (let time = 1; time < FAILURES_PER_EMAIL_AND_IP; time++) {
      assert.deepEqual(await refusal(guess), ['PasswordException', 'This is not your password'])
    }
    // The last one that is allowed is a guess at the sign-in form
    const failing = async () => {
      throw new authErrors.E_INVALID_CREDENTIALS('No')
    }
    await assert.rejects(() => throttleLogin(ben.email, IP, failing), 'No')
    const { code } = await remove(ben).catch((error) => error)
    assert.equal(code, 'E_TOO_MANY_REQUESTS')
    await ben.refresh()
    assert.isNull(ben.deletedAt)
  })

  test('the right password of before does not let them, once it was changed', async ({
    assert,
  }) => {
    const { ben } = await family()
    const old = await User.findOrFail(ben.id)
    await ben.merge({ password: 'another password' }).save()

    const [name, message] = await refusal(() => remove(old))
    assert.equal(name, 'PasswordException')
    assert.match(message, /^Your password has just been changed/)
    await ben.refresh()
    assert.isNull(ben.deletedAt)
  })

  test('the address registers again as somebody new', async ({ assert }) => {
    const { ben } = await benEverywhere()
    const { email, id } = ben
    await remove(ben)

    await registerUser(
      {
        fullName: 'Ben',
        email,
        password: 'a new password',
        passwordConfirmation: 'a new password',
      },
      IP,
      null
    )
    const person = await User.findByOrFail('email', email)

    assert.notEqual(person.id, id)
    assert.isNull(person.emailVerifiedAt)
    assert.isNull(person.currentHouseholdId)
    assert.lengthOf(await HouseholdMember.query().where('userId', person.id), 0)
    assert.lengthOf(await Account.query().where('userId', person.id), 0)
    assert.lengthOf(await invitationsFor(person), 0)
    assert.lengthOf(await told(person), 0)
  })

  test('works without a household and without a confirmed address', async ({ assert }) => {
    const person = await createPerson({ household: null, emailVerifiedAt: null })
    assert.deepEqual(await beforeDeletingLogin(person), { deletes: [], leaves: [], blockedBy: [] })

    assert.isTrue(await remove(person))
    // A second press, whose request still had the person
    assert.isFalse(await remove(person))
  })

  test('tells what goes, of what they can see themselves', async ({ assert }) => {
    const home = await benEverywhere()
    const { ben, asAnn, benBank, benCash, household, office, alone } = home
    const before = await beforeDeletingLogin(ben)

    assert.deepEqual(before, {
      // An expense and a transfer
      deletes: [{ id: alone.id, name: 'Alone', entries: 2, files: 0 }],
      leaves: [
        // Two transfers, two incomes and a loan
        {
          ...{ id: household.id, name: 'Family', entries: 4 },
          ...{ hiddenLoans: 2, hasScheduledCosts: true },
        },
        {
          ...{ id: office.id, name: 'Office', entries: 1 },
          ...{ hiddenLoans: 0, hasScheduledCosts: false },
        },
      ],
      blockedBy: [],
    })

    // Ann records something on his accounts, which stays
    await createEntry(move(benBank, benCash, 1), asAnn)
    assert.deepEqual(await beforeDeletingLogin(ben), before)
    const count = await Transaction.query().count('* as total').first()
    await remove(ben)
    const after = await Transaction.query().count('* as total').first()
    // And two of the household that he had left, which are said without a number
    assert.equal(count!.$extras.total - after!.$extras.total, 2 + 4 + 1 + 2)
  })

  test('someone who only entered things for others loses nothing of theirs', async ({ assert }) => {
    const { cat, asCat, annBank, food } = await family()
    await giveAccess(annBank, cat, { view: true, spend: true, manage: false })
    const entry = await createEntry(spend(annBank, food, 12), asCat)
    const count = await left(Transaction)
    const before = await balancesOf([annBank])

    await remove(cat)

    assert.deepEqual(await left(Transaction), count)
    assert.deepEqual(await balancesOf([annBank]), before)
    const { createdBy } = await Transaction.findOrFail(entry.id)
    assert.equal(createdBy, cat.id)
  })

  test('nobody who stays loses sight of anything', async ({ assert }) => {
    const { ben, benBank, loanOfBen, others, asAnn, asBen, asWorker } = await benEverywhere()
    // Ann may use this account, so she can record what Ben gets back on it
    const byAnn = await addRepayment(loanOfBen.id, repaying(benBank, 100), asAnn)
    const visible = async () => {
      const seen = []
      const entries = await Transaction.query().orderBy('id')
      for (const member of others) {
        const of = []
        for (const entry of entries.filter((one) => one.householdId === member.householdId))
          if (await canSeeEntry(member, entry)) of.push(entry.id)
        seen.push(of)
      }
      return seen
    }
    const client = await db.transaction()
    for (const member of [asBen, asWorker]) await leave(member, { client })
    const before = await visible()
    await client.rollback()

    await remove(ben)

    assert.deepEqual(await visible(), before)
    assert.include(before[0], byAnn.id)
    // With all entries of that loan, although she sees only hers
    assert.exists(await Loan.find(loanOfBen.id))
    assert.lengthOf(await Transaction.query().where('loanId', loanOfBen.id), 2)
  })

  test('someone who has left can delete their login too', async ({ assert }) => {
    const { asBen, ben } = await family()
    const { household } = await createOtherHousehold('Next')
    await leave(asBen)
    await enter(ben, household)
    await leave(memberIn(ben, household))
    assert.isTrue(await remove(ben))
  })
})

test.group('Deleting a login, and loans that are shared', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    await limiter.clear(['memory'])
    return async () => {
      await laterWorkSettled()
      await rm(attachmentsPath(), { recursive: true, force: true })
    }
  })

  /** What somebody sees of their loans */
  const owedTo = async (member: Member) => {
    const loans = await listLoans(member)
    return loans.map(({ loan, outstanding }) => [loan.person, outstanding])
  }
  const entriesOf = async ({ id }: Loan) => idsOf(await Transaction.query().where('loanId', id))
  const refused = async (work: () => Promise<unknown>) => {
    const [name] = await refusal(work)
    return name
  }

  test('those shared with others stay as they are, and private ones go', async ({ assert }) => {
    const { ben, cat, asAnn, asBen, asCat, annBank, benBank, household, loan, ...home } =
      await family()
    const wallet = await createAccount({ userId: cat.id, name: 'Wallet', openingBalance: 5_000 })
    const add = async (person: string, account: Account | null, with_ = PRIVATE) => {
      const { loan: added, opening } = await createLoan(lending(account, person), asBen)
      await setSharing(added.id, with_, asBen)
      if (opening) await giveFile(opening.id, ben, person)
      return added
    }
    const stay = [
      await add('To Cat', benBank, sharing({ to: [cat] })),
      await add('Managed by Cat', benBank, sharing({ managedBy: [cat] })),
      await add('To everyone', benBank, sharing({}, true)),
      await add('Old, to Cat', null, sharing({ to: [cat] })),
      await add('Old, to everyone', null, sharing({}, true)),
    ]
    for (const { id, person } of stay) {
      const { id: his } = await addRepayment(id, repaying(benBank, 30), asBen)
      await giveFile(his, ben, `${person}, by Ben`)
      await addRepayment(id, repaying(wallet, 20), asCat)
    }
    const go = [home.loanOfBen, home.oldLoan]
    go.push(await add('Private', benBank), await add('Old, private', null))
    for (const { id } of go) await addRepayment(id, repaying(benBank, 30), asBen)
    // A share of his own ends, and what it was of stays
    await setSharing(loan.id, sharing({ managedBy: [ben, cat] }), asAnn)

    const entries = await Promise.all(stay.map(entriesOf))
    const balances = await balancesOf([annBank, wallet])
    const catSees = await owedTo(asCat)
    const { leaves } = await beforeDeletingLogin(ben)
    const count = async () => {
      const of = { household_id: household.id }
      const [{ total }] = await db.from('transactions').where(of).count('* as total')
      return total
    }
    const total = await count()

    await remove(ben)
    await laterWorkSettled()

    for (const { id, person } of stay) assert.exists(await Loan.find(id), person)
    for (const { id, person } of go) assert.isNull(await Loan.find(id), person)
    assert.deepEqual(await Promise.all(stay.map(entriesOf)), entries)
    assert.deepEqual(await balancesOf([annBank, wallet]), balances)
    assert.deepEqual(await owedTo(asCat), catSees)
    assert.lengthOf(catSees, 6)
    const files = await Attachment.query().orderBy('id')
    assert.sameMembers(
      files.map(({ storagePath }) => storagePath),
      [
        ...['To Cat', 'Managed by Cat', 'To everyone'],
        ...stay.map(({ person }) => `${person}, by Ben`),
      ]
    )
    assert.lengthOf(await LoanShare.query().where('userId', ben.id), 0)
    assert.exists(await LoanShare.query().where({ loanId: loan.id, userId: cat.id }).first())

    // The openings of two, a repayment of each of the four, and the income
    assert.deepInclude(leaves[0], { entries: 2 + 4 + 1, hiddenLoans: 4 })
    assert.equal(total - (await count()), leaves[0].entries)

    // Those who are left go on with it
    await addRepayment(stay[3].id, repaying(wallet, 950), asCat)
    const settled = await findLoan(asCat, stay[3].id)
    assert.isTrue(settled!.settled)
    assert.isTrue((await findLoan(asCat, stay[1].id))!.manage)
  })

  test('a loan that was shared only with someone who is gone goes too', async ({ assert }) => {
    for (const [index, leavesFirst] of [false, true].entries()) {
      const { ben, cat, dan, asBen, asCat, benBank, annBank, home } = await withDan()
      const { loan: named } = await createLoan(lending(benBank, 'Named'), asBen)
      const { loan: old } = await createLoan(lending(null, 'Old'), asBen)
      const { loan: common } = await createLoan(lending(benBank, 'Common'), asBen)
      for (const { id } of [named, old]) {
        await setSharing(id, sharing({ to: [cat], managedBy: [dan] }), asBen)
      }
      await setSharing(common.id, sharing({ managedBy: [cat] }, true), asBen)
      const place = `named ${index}`
      const opening = await Transaction.query().where('loanId', named.id).firstOrFail()
      await giveFile(opening.id, ben, place)
      const before = await balancesOf([annBank])

      await remove(dan)
      if (leavesFirst) await leave(asBen)
      await remove(ben)
      for (const { id } of [named, old, common]) assert.exists(await Loan.find(id))
      assert.isNotNull(await findLoan(asCat, named.id))
      if (leavesFirst) await leave(asCat)
      await remove(cat)

      for (const { id } of [named, old]) assert.isNull(await Loan.find(id))
      assert.isNull(await Transaction.find(opening.id))
      assert.isNull(await Attachment.findBy('storagePath', place))
      // Ann is still there to see this one
      assert.isNotNull(await findLoan(home.asAnn, common.id))
      assert.deepEqual(await balancesOf([annBank]), before)
    }
  })

  test('tells of the entries of a shared loan that go with the last who sees it', async ({
    assert,
  }) => {
    const { ben, cat, asBen, asCat, benBank, household } = await family()
    const { loan } = await createLoan(lending(benBank, 'Shared'), asBen)
    await setSharing(loan.id, sharing({ to: [cat] }), asBen)
    await remove(ben)
    // She sees all of it, on the page of the loan
    assert.lengthOf((await findLoan(asCat, loan.id))!.entries, 1)
    const count = async () => {
      const [{ total }] = await db
        .from('transactions')
        .where('household_id', household.id)
        .count('* as total')
      return total
    }
    const before = await count()
    const { leaves } = await beforeDeletingLogin(cat)

    await remove(cat)

    assert.equal(before - (await count()), 1)
    assert.equal(leaves[0].entries, 1)
  })

  test('a repayment is only lost once nobody can ever see its loan', async ({ assert }) => {
    const { ann, ben, cat, dan, asAnn, asBen, asCat, asDan, annBank, benBank, home } =
      await withDan()
    const wallet = await createAccount({ userId: cat.id, name: 'Wallet' })
    for (const person of [cat, dan]) await giveAccess(annBank, person, { spend: true })
    const { loan } = await createLoan(lending(null, 'Old'), asBen)
    await setSharing(loan.id, sharing({ to: [cat], managedBy: [dan] }, false), asBen)
    // By Cat, on the accounts of Ann and of herself. Ann never saw the loan
    const onAnn = await addRepayment(loan.id, repaying(annBank, 100), asCat)
    const second = await addRepayment(loan.id, repaying(annBank, 1), asDan)
    const own = await addRepayment(loan.id, repaying(wallet, 10), asCat)
    // And never lost: one that somebody can still see by their account
    const { loan: usual } = await createLoan(lending(benBank, 'Usual'), asBen)
    const ofUsual = await addRepayment(usual.id, repaying(annBank, 5), asBen)
    const offered = async (member = asAnn) => {
      const entries = await loadDetails(member, [onAnn, second, own, ofUsual])
      return [...(await lostRepayments(member, entries, changeableEntries(entries)))]
    }
    const assertKept = async (why: string) => {
      assert.deepEqual(await offered(), [], why)
      for (const { id } of [onAnn, ofUsual]) {
        assert.equal(await refused(() => deleteLostRepayment(id, asAnn)), 'LedgerException', why)
        assert.exists(await Transaction.find(id), why)
      }
    }

    await assertKept('Ben is there')
    await leave(asBen)
    await assertKept('Ben may return')
    await remove(ben)
    await assertKept('shared with Cat and Dan')
    assert.isNotNull(await findLoan(asCat, loan.id))
    await setSharing(loan.id, sharing({ managedBy: [dan] }, true), asDan)
    await assertKept('shared with everyone')
    await setSharing(loan.id, sharing({ managedBy: [dan] }), asDan)
    await assertKept('shared with Dan')
    await leave(asDan)
    // Dan has only recorded one on the account of Ann, which gives him no sight of it
    await assertKept('Cat sees it by her account')
    assert.isNotNull(await findLoan(asCat, loan.id))
    await leave(asCat)
    await assertKept('Cat may return')
    await joinHousehold(home.household.id, cat)
    assert.isNotNull(await findLoan(asCat, loan.id))
    const before = await balancesOf([annBank])

    await remove(cat)

    assert.sameMembers(await offered(), [onAnn.id, second.id])
    assert.deepEqual(await balancesOf([annBank]), before)
    assert.isNull(await findLoan(asAnn, loan.id))
    // Not for someone who may not use the account
    const guest = await createPerson({ household: home.household })
    const asGuest = memberIn(guest, home.household)
    assert.deepEqual(await offered(asGuest), [])
    assert.equal(await refused(() => deleteLostRepayment(onAnn.id, asGuest)), 'LedgerException')

    await deleteLostRepayment(onAnn.id, asAnn)
    assert.exists(await Loan.find(loan.id))
    await deleteLostRepayment(second.id, asAnn)
    assert.deepEqual(await balancesOf([annBank]), { 'Ann bank': before['Ann bank'] - 101 })
    assert.equal(await refused(() => deleteLostRepayment(ofUsual.id, asAnn)), 'LedgerException')
    assert.equal(ann.id, annBank.userId)
  })

  test('a lost loan goes with its last repayment', async ({ assert }) => {
    const { ben, cat, asAnn, asBen, asCat, annBank } = await family()
    await giveAccess(annBank, cat, { spend: true })
    const { loan } = await createLoan(lending(null, 'Old'), asBen)
    await setSharing(loan.id, sharing({ to: [cat] }), asBen)
    const { id } = await addRepayment(loan.id, repaying(annBank, 100), asCat)
    await remove(ben)
    assert.equal(await refused(() => deleteLostRepayment(id, asAnn)), 'LedgerException')

    // She has nothing of her own in it, and her share does not come back
    await leave(asCat)
    await deleteLostRepayment(id, asAnn)

    assert.isNull(await Loan.find(loan.id))
  })

  async function withDan() {
    const home = await family()
    const dan = await createPerson({ household: home.household, fullName: 'Dan' })
    return { ...home, home, dan, asDan: memberIn(dan, home.household) }
  }
})
