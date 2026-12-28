import Attachment from '#models/attachment'
import Category from '#models/category'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import LimitCheck from '#models/limit_check'
import Notification from '#models/notification'
import PushDelivery from '#models/push_delivery'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import logger from '@adonisjs/core/services/logger'
import { setAccess } from '#services/account_access'
import { updateAccount } from '#services/accounts'
import { laterWorkSettled } from '#services/after_answer'
import { attachmentsPath, saveWithAttachments } from '#services/attachments'
import { setDefaultLimit } from '#services/budgets'
import { createCategory as addCategory } from '#services/categories'
import { today } from '#services/dates'
import { deleteHousehold } from '#services/deleting_household'
import { switchHousehold } from '#services/households'
import { answerInvitation, invite } from '#services/invitations'
import { leaveHousehold } from '#services/leaving'
import { countCash, createEntry, deleteEntry, updateEntry } from '#services/ledger'
import { runLimitCheck, sweepLimitChecks } from '#services/limit_checks'
import { addRepayment, createLoan } from '#services/loans'
import { markAllRead } from '#services/notifications'
import { passOnHousehold } from '#services/passing_on'
import { startPushes } from '#services/push_delivery'
import { runReminders } from '#services/reminders'
import { createScheduledItem, markPaid } from '#services/scheduled_items'
import { costing, family, lending, move, repaying, spend } from '#tests/helpers/former_member'
import { balancesOf, leftFamily, type LeftFamily } from '#tests/helpers/household_to_delete'
import { createOtherHousehold, createPerson, enter, leave } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, IP, memberIn } from '#tests/helpers/invitations'
import { createAccount, waitForLocks } from '#tests/helpers/ledger'
import { forgetMails } from '#tests/helpers/mail'
import { fakePushService } from '#tests/helpers/push'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Deleting a household at the same moment as anything else about it, and about the
 * accounts of its former members. These need rows that other connections can see, so
 * there is no transaction around them, and all rows are deleted after each.
 */

const TABLES = [
  ...['scheduled_items', 'transactions', 'loans', 'notifications', 'reminder_days'],
  ...['accounts', 'households', 'users'],
]

const HAS_MEMBERS = /^There are other members in this household/
const NOT_OWNER = /^Only the owner of this household can delete it$/
const NO_INVITATION = 'This invitation does not exist'

/** For people. Whatever else PostgreSQL says is a mistake, but for these two */
const FOR_PEOPLE = [
  ...['HouseholdError', 'InvitationError', 'LedgerError', 'LoanError', 'ScheduledItemError'],
  ...['CategoryError', 'BudgetError', 'AccountError', 'AccessError', 'AttachmentError'],
]
/** The exception handler has words for it when the household is gone */
const MISSING_ROW = '23503'

type Work = () => Promise<unknown>

/** What each says, null if it was done */
async function messages(work: Promise<unknown>[]) {
  const settled = await Promise.allSettled(work)
  return settled.map((one) => {
    if (one.status === 'fulfilled') return null
    const { name, message, code } = one.reason as Error & { code?: string }
    if (code === MISSING_ROW) return 'gone'
    if (!FOR_PEOPLE.includes(name)) throw one.reason
    return message
  })
}

/** Starts each once the ones before it wait for a lock that "hold" takes, and lets them go */
async function behind(
  hold: (client: TransactionClientContract) => Promise<unknown>,
  ...work: Work[]
) {
  const client = await db.transaction()
  try {
    await hold(client)
    const running: Promise<unknown>[] = []
    for (const start of work) {
      running.push(start())
      running.at(-1)!.catch(() => {})
      await waitForLocks(running.length)
    }
    await client.commit()
    return await messages(running)
  } finally {
    if (!client.isCompleted) await client.rollback()
  }
}

const storedFiles = () => readdir(attachmentsPath()).catch(() => [])

test.group('Deleting a household at once with', (group) => {
  const logged: string[] = []

  group.each.setup(async () => {
    forgetMails()
    await limiter.clear(['memory'])
    logged.length = 0
    const { warn, error } = logger
    logger.warn = ((...args: unknown[]) => {
      logged.push(String(args.at(-1)))
      return (warn as (...all: unknown[]) => void).apply(logger, args)
    }) as typeof warn
    logger.error = ((...args: unknown[]) => {
      logged.push(String(args.at(-1)))
      return (error as (...all: unknown[]) => void).apply(logger, args)
    }) as typeof error
    return async () => {
      logger.warn = warn
      logger.error = error
      await invitationsSettled()
      for (const table of TABLES) await db.from(table).delete()
      await rm(attachmentsPath(), { recursive: true, force: true })
    }
  })

  const deadlocks = () => logged.filter((message) => message.includes('deadlock')).length
  const remove = (household: Household, owner: { id: number }) => () =>
    deleteHousehold(household.name, { id: owner.id, householdId: household.id })
  const isThere = async ({ id }: { id: number }) => (await Household.find(id)) !== null

  const holdingHousehold =
    ({ id }: Household) =>
    (client: TransactionClientContract) =>
      client.rawQuery('select id from households where id = ? for update', [id])
  /**
   * The last row that the deletion locks, so that it has all others by then. "for
   * share", as every write takes it: that can still pass
   */
  const holdingOwner =
    ({ id, ownerId }: Household) =>
    (client: TransactionClientContract) =>
      client.rawQuery(
        'select id from household_members where household_id = ? and user_id = ? for share',
        [id, ownerId]
      )

  test('itself', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Home')
    const twice = [remove(household, owner), remove(household, owner)]

    assert.deepEqual(await behind(holdingHousehold(household), ...twice), [null, null])
    assert.isFalse(await isThere(household))
  })

  test('an answer to an invitation', async ({ assert }) => {
    for (const answer of ['accepted', 'declined'] as const) {
      for (const first of ['answer', 'delete']) {
        const { household, owner } = await createOtherHousehold('Home')
        const guest = await createPerson({ household: null })
        const { id } = await inviteTo(household, guest.email)
        const work = [() => answerInvitation(id, answer, guest), remove(household, owner)]
        if (first === 'delete') work.reverse()

        const said = await behind(holdingHousehold(household), ...work)

        if (first === 'delete') assert.deepEqual(said, [null, NO_INVITATION])
        else if (answer === 'declined') assert.deepEqual(said, [null, null])
        else assert.match(said[1]!, HAS_MEMBERS)
        const joined = await HouseholdMember.query().where('userId', guest.id)
        assert.equal(joined.length > 0, first === 'answer' && answer === 'accepted')
        assert.equal(await isThere(household), joined.length > 0)
      }
    }
  })

  test('inviting', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Home')
    const member = memberIn(owner, household)
    const send = (email: string) => () => invite(email, member, IP, Promise.resolve())

    const said = await behind(
      holdingHousehold(household),
      send('early@example.com'),
      remove(household, owner),
      send('late@example.com')
    )
    assert.deepEqual(said, [null, null, 'Only the owner of this household can invite others'])
  })

  test('the last other member leaving', async ({ assert }) => {
    const { household, ann, ben, cat } = await family()
    await leave(memberIn(cat, household))
    const leaving = () => leaveHousehold(memberIn(ben, household))

    const [refused, left] = await behind(
      holdingHousehold(household),
      remove(household, ann),
      leaving
    )
    assert.match(refused!, HAS_MEMBERS)
    assert.isNull(left)
    await HouseholdMember.query().where('userId', ben.id).update({ leftAt: null })
    const said = await behind(holdingHousehold(household), leaving, remove(household, ann))
    assert.deepEqual(said, [null, null])
    assert.isFalse(await isThere(household))
  })

  test('passing it on', async ({ assert }) => {
    const { household, ann, ben, asAnn } = await family()
    const passOn = () => passOnHousehold(ben.id, asAnn)

    const [first, passed] = await behind(
      holdingHousehold(household),
      remove(household, ann),
      passOn
    )
    assert.match(first!, HAS_MEMBERS)
    assert.isNull(passed)
    await passOnHousehold(ann.id, memberIn(ben, household))
    const [again, second] = await behind(
      holdingHousehold(household),
      passOn,
      remove(household, ann)
    )
    assert.isNull(again)
    assert.match(second!, NOT_OWNER)
    assert.isTrue(await isThere(household))
  })

  /** What the owner may be doing in another tab. Each gets a home of its own */
  const WRITES: Record<
    string,
    (home: LeftFamily, options: { client?: TransactionClientContract }) => Promise<unknown>
  > = {
    'an expense': ({ annBank, food, asAnn }, options) =>
      createEntry(spend(annBank, food, 9), asAnn, options),
    // Neither is in any entry yet, so the deletion has not locked them
    'a transfer between unused accounts': async ({ annSpare, ann, asAnn }, options) => {
      const other = await createAccount({ userId: ann.id })
      return createEntry(move(annSpare, other, 9), asAnn, options)
    },
    'a changed entry': ({ forBen, annCash, food, asAnn }, options) =>
      updateEntry(forBen.id, spend(annCash, food, 9), asAnn, options),
    'a deleted entry': async ({ asAnn, annCash, annCard, ann }, options) => {
      const { id } = await Transaction.query()
        .where({ fromAccountId: annCash.id, toAccountId: annCard.id, createdBy: ann.id })
        .firstOrFail()
      return deleteEntry(id, asAnn, options)
    },
    'a paid cost': ({ gym, annBank, asAnn }, options) =>
      markPaid(
        gym.id,
        { dueOn: today(), amount: 700, date: today(), fromAccountId: annBank.id },
        asAnn,
        options
      ),
    'a loan': ({ annBank, asAnn }, options) => createLoan(lending(annBank), asAnn, options),
    'a loan from before the app': ({ asAnn }, options) => createLoan(lending(null), asAnn, options),
    'a repayment': ({ loan, annBank, asAnn }, options) =>
      addRepayment(loan.id, repaying(annBank, 9), asAnn, options),
    'a cash count': ({ annCash, asAnn }, options) =>
      countCash({ accountId: annCash.id, countedAmount: 3 }, asAnn, options),
    'a limit': ({ food, asAnn }, options) => setDefaultLimit(asAnn, food.id, 900, options),
  }

  for (const [title, write] of Object.entries(WRITES)) {
    test(`${title}, saved first`, async ({ assert }) => {
      const home = await leftFamily()
      const { household, ann, ofFormer, annBank, annCash } = home
      const former = await balancesOf(ofFormer)

      const said = await behind((client) => write(home, { client }), remove(household, ann))

      assert.deepEqual(said, [null])
      assert.isFalse(await isThere(household))
      assert.deepEqual(await balancesOf(ofFormer), former)
      assert.deepEqual(await balancesOf([annBank, annCash]), {
        'Ann bank': 90_000 - 11,
        'Ann cash': 2_000,
      })
      assert.equal(deadlocks(), 0)
    })

    test(`${title}, which comes after`, async ({ assert }) => {
      const home = await leftFamily()
      const { household, ann, ofFormer, annBank, annCash } = home
      const former = await balancesOf(ofFormer)

      const client = await db.transaction()
      let said: (string | null)[]
      try {
        await holdingOwner(household)(client)
        const removing = remove(household, ann)()
        removing.catch(() => {})
        await waitForLocks(1)
        const writing = write(home, {})
        writing.catch(() => {})
        // It waits for the deletion, or is done and goes with the others
        await Promise.race([writing.catch(() => {}), waitForLocks(2)])
        await client.commit()
        said = await messages([removing, writing])
      } finally {
        if (!client.isCompleted) await client.rollback()
      }

      assert.isNull(said[0])
      assert.isFalse(await isThere(household))
      assert.lengthOf(await Transaction.query().where('householdId', household.id), 0)
      assert.deepEqual(await balancesOf(ofFormer), former)
      assert.deepEqual(await balancesOf([annBank, annCash]), {
        'Ann bank': 90_000 - 11,
        'Ann cash': 2_000,
      })
      assert.equal(deadlocks(), 0)
    })
  }

  test('an entry with a file', async ({ assert }) => {
    const folder = await mkdtemp(join(tmpdir(), 'meowth-deleting-'))
    const tmpPath = join(folder, 'file')
    await writeFile(tmpPath, '%PDF-1.4 content')
    const file = { tmpPath, name: 'receipt.pdf', size: 16 }
    const save = ({ annBank, food, asAnn }: LeftFamily, meanwhile: () => Promise<unknown>) =>
      saveWithAttachments(
        async (client) => {
          const entry = await createEntry(spend(annBank, food, 9), asAnn, { client })
          await meanwhile()
          return entry
        },
        { add: [file], removeIds: [] },
        asAnn
      )

    try {
      // Its row is saved, and the deletion waits for it
      const early = await leftFamily()
      let removing: Promise<unknown>
      const saved = await save(early, async () => {
        removing = remove(early.household, early.ann)()
        removing.catch(() => {})
        await waitForLocks(1)
      })
      assert.exists(saved.id)
      assert.deepEqual(await messages([removing!]), [null])
      await laterWorkSettled()
      assert.lengthOf(await Attachment.all(), 0)
      assert.lengthOf(await storedFiles(), 0)

      const late = await leftFamily()
      await remove(late.household, late.ann)()
      const [said] = await messages([save(late, async () => {})])
      assert.isNotNull(said)
      assert.lengthOf(await storedFiles(), 0)
    } finally {
      await rm(folder, { recursive: true })
    }
  })

  test('a new category, or a right for someone who has left', async ({ assert }) => {
    const { household, ann, ben, asAnn, annBank } = await leftFamily()
    const [removed, added, given] = await behind(
      holdingOwner(household),
      remove(household, ann),
      // Under one that the deletion has locked
      async () => {
        const { id: parentId } = await Category.findByOrFail({
          ...{ householdId: household.id, name: 'Food' },
        })
        return addCategory(asAnn, { name: 'New', kind: 'expense', parentId })
      },
      () => setAccess(annBank.id, ben.id, { view: true, spend: false, manage: false }, asAnn)
    )
    assert.isNull(removed)
    assert.isNotNull(added)
    assert.isNotNull(given)
    assert.isFalse(await isThere(household))
  })

  test('opening it', async ({ assert }) => {
    const { household, ann, office } = await leftFamily()
    await ann.merge({ currentHouseholdId: office.id }).save()
    const said = await behind(holdingOwner(household), remove(household, ann), () =>
      switchHousehold(household.id, ann)
    )
    assert.deepEqual(said, [null, 'You do not belong to this household'])
    await ann.refresh()
    assert.equal(ann.currentHouseholdId, office.id)
  })

  /** What a former member does elsewhere, and what it does to their balances */
  const ELSEWHERE: Record<string, [(home: LeftFamily) => Promise<unknown>, object]> = {
    'an entry': [
      ({ benBank, rent, ben, office }) =>
        createEntry(spend(benBank, rent, 13), memberIn(ben, office)),
      { 'Ben bank': 50_000 - 1_055 - 13 },
    ],
    'a cash count': [
      ({ benCash, ben, office }) =>
        countCash({ accountId: benCash.id, countedAmount: 5 }, memberIn(ben, office)),
      { 'Ben cash': 5 },
    ],
    'an edit of the opening balance': [
      ({ benBank, ben, office }) =>
        updateAccount(
          benBank.id,
          { name: 'Ben bank', openingBalance: 50_100, openingWas: 50_000 },
          memberIn(ben, office)
        ),
      { 'Ben bank': 50_100 - 1_055 },
    ],
  }

  for (const [title, [work, change]] of Object.entries(ELSEWHERE)) {
    for (const first of ['former member', 'delete']) {
      test(`${title} of a former member elsewhere, ${first} first`, async ({ assert }) => {
        const home = await leftFamily()
        const { household, ann, benBank, benCash, ofFormer } = home
        const before = await balancesOf(ofFormer)
        assert.equal(before['Ben bank'], 50_000 - 1_055)
        const both = [() => work(home), remove(household, ann)]
        if (first === 'delete') both.reverse()

        const said = await behind(
          (client) =>
            client
              .from('accounts')
              .whereIn('id', [benBank.id, benCash.id])
              .forUpdate()
              .select('id'),
          ...both
        )

        const refused = first === 'delete' && title.startsWith('an edit')
        assert.isNull(said[first === 'delete' ? 0 : 1])
        if (refused) assert.match(said[1]!, /^The opening balance has changed/)
        else assert.isNull(said[first === 'delete' ? 1 : 0])
        assert.deepEqual(await balancesOf(ofFormer), { ...before, ...(refused ? {} : change) })
      })
    }
  }

  test('an edit that comes after it, from a form of before', async ({ assert }) => {
    const { household, ann, ben, office, benBank } = await leftFamily()
    const before = await balancesOf([benBank])
    const openingWas = benBank.openingBalance
    const edit = (openingBalance: number) => () =>
      updateAccount(
        benBank.id,
        { name: 'Ben bank', openingBalance, openingWas },
        memberIn(ben, office)
      )

    const [removed, renamed, changed] = await behind(
      holdingOwner(household),
      remove(household, ann),
      edit(openingWas),
      edit(openingWas + 1)
    )

    assert.deepEqual([removed, renamed], [null, null])
    assert.match(changed!, /^The opening balance has changed/)
    assert.deepEqual(await balancesOf([benBank]), before)
  })

  test('the deletion of another one with the same accounts', async ({ assert }) => {
    const { household: first, owner: ann } = await createOtherHousehold('First')
    const { household: second, owner: ben } = await createOtherHousehold('Second')
    const accounts = [
      await createAccount({ userId: ann.id, name: 'A1', openingBalance: 10 }),
      await createAccount({ userId: ben.id, name: 'B1', openingBalance: 20 }),
      await createAccount({ userId: ann.id, name: 'A2', openingBalance: 30 }),
      await createAccount({ userId: ben.id, name: 'B2', openingBalance: 40 }),
    ]
    const [a1, b1, a2, b2] = accounts
    // Each was in the household of the other, and both used all accounts in each
    for (const [household, owner, guest] of [
      [first, ann, ben],
      [second, ben, ann],
    ] as const) {
      await enter(guest, household)
      const amount = household === first ? 3 : 500
      await createEntry(move(a1, b2, amount), memberIn(ann, household))
      await createEntry(move(b1, a2, amount * 2), memberIn(ben, household))
      await leave(memberIn(guest, household))
      assert.notEqual(owner.id, guest.id)
    }

    const said = await behind(
      (client) => client.from('accounts').where('id', a1.id).forUpdate().select('id'),
      remove(first, ann),
      remove(second, ben)
    )

    assert.deepEqual(said, [null, null])
    // What each did in the household of the other stays with them
    assert.deepEqual(await balancesOf(accounts), {
      A1: 10 - 500,
      B1: 20 - 6,
      A2: 30 + 1_000,
      B2: 40 + 3,
    })
    assert.lengthOf(await Transaction.all(), 0)
    assert.equal(deadlocks(), 0)
  })

  test('the check of a limit', async ({ assert, cleanup }) => {
    const push = await fakePushService(cleanup)

    for (const first of ['worker', 'delete']) {
      const { household, ann, asAnn, annBank, food } = await leftFamily()
      await push.device().saveFor(ann)
      await setDefaultLimit(asAnn, food.id, 1)
      await createEntry(spend(annBank, food, 5), asAnn)
      const check = await LimitCheck.query().whereNull('doneAt').orderBy('id', 'desc').firstOrFail()
      const work = [() => runLimitCheck(check.id), remove(household, ann)]
      if (first === 'delete') work.reverse()

      // The alert waits for its category
      const hold =
        first === 'delete'
          ? holdingOwner(household)
          : (client: TransactionClientContract) =>
              client.from('categories').where('id', food.id).forUpdate().select('id')
      assert.deepEqual(await behind(hold, ...work), [null, null])

      assert.isFalse(await isThere(household))
      await startPushes()
      assert.lengthOf(await Notification.all(), 0)
      assert.lengthOf(await PushDelivery.all(), 0)
    }
    assert.equal(deadlocks(), 0)
  })

  test('reminders that come after', async ({ assert }) => {
    const { household, ann } = await leftFamily()
    const morning = new Date(`${today()}T06:00:00Z`)

    const said = await behind(holdingOwner(household), remove(household, ann), () =>
      runReminders(morning)
    )

    assert.deepEqual(said, [null, null])
    const about = await Notification.query().where('householdId', household.id)
    assert.lengthOf(about, 0)
    // The worker would only log that it was stopped
    assert.deepEqual(logged, [])
  })

  test('reminders that hold a cost already', async ({ assert }) => {
    const { household, ann, gym } = await leftFamily()
    const morning = new Date(`${today()}T06:00:00Z`)

    const said = await behind(
      (client) => client.from('scheduled_items').where('id', gym.id).forUpdate().select('id'),
      () => runReminders(morning),
      remove(household, ann)
    )

    assert.deepEqual(said, [null, null])
    assert.isFalse(await isThere(household))
    assert.lengthOf(await Notification.query().where('householdId', household.id), 0)
    assert.equal(deadlocks(), 0)
  })

  test('something that locks in another order, which it survives', async ({ assert }) => {
    const { household, ann, asAnn, annBank, food, ofFormer } = await leftFamily()
    const former = await balancesOf(ofFormer)
    const entry = await createEntry(spend(annBank, food, 5), asAnn)
    const client = await db.transaction()
    let removing: Promise<unknown>
    try {
      await client.from('limit_checks').where('transaction_id', entry.id).forUpdate().select('id')
      removing = remove(household, ann)()
      removing.catch(() => {})
      await waitForLocks(1)
      // The deletion has it, and PostgreSQL stops whoever has waited for a second
      await client.from('transactions').where('id', entry.id).forUpdate().select('id')
      await client.commit()
    } finally {
      if (!client.isCompleted) await client.rollback()
    }

    assert.deepEqual(await messages([removing!]), [null])
    assert.equal(deadlocks(), 1)
    assert.isFalse(await isThere(household))
    assert.deepEqual(await balancesOf(ofFormer), former)
  })

  /** In no order at all, to find a pair of locks that nobody thought of */
  test('everything together', async ({ assert }) => {
    for (let round = 0; round < 6; round++) {
      const home = await leftFamily()
      const { household, ann, ben, asAnn, office, rent, food, gym, loan } = home
      const { annBank, annCash, benBank, benCash, ofFormer, catWallet, cat } = home
      const guest = await createPerson({ household: null })
      const invitation = await inviteTo(household, guest.email)
      const before = await balancesOf(ofFormer)
      const there = memberIn(ben, office)
      const paid = { dueOn: today(), amount: 7, date: today(), fromAccountId: annBank.id }
      const morning = new Date(`${today()}T06:00:00Z`)

      const elsewhere: Work[] = [
        () => createEntry(move(benBank, benCash, 7), there),
        () => createEntry(move(benCash, catWallet, 9), there),
        () => createEntry(spend(catWallet, rent, 2), memberIn(cat, office)),
      ]
      const inside: Work[] = [
        () => createEntry(spend(annBank, food, 5), asAnn),
        () => createEntry(move(annCash, annBank, 5), asAnn),
        () => markPaid(gym.id, paid, asAnn),
        () => addRepayment(loan.id, repaying(annBank, 1), asAnn),
        () => createScheduledItem(costing('New', food, annBank), asAnn),
        () => answerInvitation(invitation.id, 'declined', guest),
        () => runReminders(morning),
        () => sweepLimitChecks(),
        () => setDefaultLimit(asAnn, food.id, 5),
        () => switchHousehold(household.id, ann),
        () => markAllRead(ann),
      ]
      const work = [remove(household, ann), ...elsewhere, ...inside]
      // Another order each time
      const shift = (round * 5) % work.length
      const mixed = [...work.slice(shift), ...work.slice(0, shift)]
      const said = await messages(mixed.map((start) => start()))

      assert.isNull(said[(work.length - shift) % work.length])
      assert.isFalse(await isThere(household))
      assert.isTrue(elsewhere.every((one) => said[mixed.indexOf(one)] === null))
      assert.deepEqual(await balancesOf(ofFormer), {
        ...before,
        'Ben bank': before['Ben bank'] - 7,
        'Ben cash': before['Ben cash'] + 7 - 9,
        'Cat wallet': before['Cat wallet'] + 9 - 2,
      })
      await invitationsSettled()
      await limiter.clear(['memory'])
    }
  })
})
