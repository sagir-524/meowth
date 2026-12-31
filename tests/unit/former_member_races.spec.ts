import AccountPermission from '#models/account_permission'
import HouseholdMember from '#models/household_member'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { setAccess } from '#services/access/account_sharing_service'
import { findBalance } from '#services/accounts/balance_service'
import { today } from '#utils/dates'
import { joinHousehold, switchHousehold } from '#services/households/household_service'
import { countCash, createEntry, deleteEntry, updateEntry } from '#services/ledger/ledger_service'
import { addRepayment, createLoan, deleteRepayment } from '#services/loans/loan_service'
import {
  createScheduledItem,
  markPaid,
  updateScheduledItem,
} from '#services/planning/scheduled_item_service'
import {
  ALL,
  costing,
  earn,
  family,
  lending,
  move,
  repaying,
  spend,
  type Family,
} from '#tests/helpers/former_member'
import { leave } from '#tests/helpers/households'
import { createAccount, insertEntry, waitForLockOn, waitForLocks } from '#tests/helpers/ledger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Someone leaves while something about them is being saved. These need rows that other
 * connections can see, so there is no transaction around them, and all rows are deleted
 * after each.
 */

const TABLES = [
  ...['attachments', 'scheduled_items', 'transactions', 'loans', 'accounts'],
  ...['households', 'users'],
]

type Options = { client?: TransactionClientContract }
type Write = {
  title: string
  run: (home: Family, options: Options) => Promise<unknown>
  /** What it says when they are gone. Null if it is done all the same */
  refused: RegExp | null
}

const paying = (accountId: number) => ({
  ...{ dueOn: today(), amount: 700, date: today(), fromAccountId: accountId },
})

const NO_ACCOUNT = /^This account does not exist$/
const NO_PERSON = /^This person is not in/
const HAS_FORMER = /because it is on an account of someone who has left the household$/
/** From PostgreSQL. The screen is told in words by the exception handler */
const DATABASE = /This person has left the household/

/** Every kind of write that names Ben, or is on an account of his. Ann does it if she can. */
const WRITES: Write[] = [
  {
    title: 'an expense on their account',
    run: ({ benBank, food, asAnn }, o) => createEntry(spend(benBank, food), asAnn, o),
    refused: NO_ACCOUNT,
  },
  {
    title: 'an income on their account',
    run: ({ benBank, salary, asAnn }, o) => createEntry(earn(benBank, salary), asAnn, o),
    refused: NO_ACCOUNT,
  },
  {
    title: 'a transfer to their account',
    run: ({ annBank, benBank, asAnn }, o) => createEntry(move(annBank, benBank), asAnn, o),
    refused: NO_ACCOUNT,
  },
  {
    title: 'an expense for them',
    run: ({ annBank, food, ben, asAnn }, o) =>
      createEntry(spend(annBank, food, 9, ben.id), asAnn, o),
    refused: NO_PERSON,
  },
  {
    title: 'an expense that they record on the account of someone else',
    run: ({ annBank, food, asBen }, o) => createEntry(spend(annBank, food), asBen, o),
    refused: NO_ACCOUNT,
  },
  {
    title: 'a changed expense on their account',
    run: ({ paidByBen, benBank, food, asAnn }, o) =>
      updateEntry(paidByBen.id, spend(benBank, food, 9), asAnn, o),
    refused: HAS_FORMER,
  },
  {
    title: 'a deleted transfer to their account',
    run: ({ toBen, asAnn }, o) => deleteEntry(toBen.id, asAnn, o),
    refused: HAS_FORMER,
  },
  {
    title: 'a cash count of theirs by someone else',
    run: ({ benCash, asAnn }, o) =>
      countCash({ accountId: benCash.id, countedAmount: 40 }, asAnn, o),
    refused: NO_ACCOUNT,
  },
  {
    title: 'a cash count of their own',
    run: ({ benCash, asBen }, o) =>
      countCash({ accountId: benCash.id, countedAmount: 40 }, asBen, o),
    refused: NO_ACCOUNT,
  },
  {
    title: 'a cost paid from their account',
    run: ({ rent, benBank, asAnn }, o) => markPaid(rent.id, paying(benBank.id), asAnn, o),
    refused: NO_ACCOUNT,
  },
  {
    // The cost is the household's by then
    title: 'a cost that was for them, paid',
    run: ({ gym, annBank, asAnn }, o) => markPaid(gym.id, paying(annBank.id), asAnn, o),
    refused: null,
  },
  {
    title: 'a cost that is planned for them',
    run: ({ food, ben, asAnn }, o) =>
      createScheduledItem(costing('New', food, null, ben.id), asAnn, o),
    refused: NO_PERSON,
  },
  {
    title: 'a cost that is set to their account',
    run: ({ water, food, benBank, asAnn }, o) =>
      updateScheduledItem(water.id, costing('Water', food, benBank), asAnn, o),
    refused: NO_ACCOUNT,
  },
  {
    title: 'a repayment into their account',
    run: ({ loan, benBank, asAnn }, o) => addRepayment(loan.id, repaying(benBank), asAnn, o),
    refused: NO_ACCOUNT,
  },
  {
    title: 'a repayment that is deleted from their account',
    run: ({ repaidToBen, asAnn }, o) => deleteRepayment(repaidToBen.id, asAnn, o),
    refused: HAS_FORMER,
  },
  {
    title: 'a loan of theirs from before the app',
    run: ({ asBen }, o) => createLoan(lending(null), asBen, o),
    refused: DATABASE,
  },
  {
    title: 'a right that they are given',
    run: ({ annBank, ben, asAnn }, o) => setAccess(annBank.id, ben.id, ALL, asAnn, o),
    refused: NO_PERSON,
  },
  {
    title: 'a right that they give',
    run: ({ benBank, cat, asBen }, o) => setAccess(benBank.id, cat.id, ALL, asBen, o),
    refused: /^You are no longer in this household$/,
  },
]

const messageOf = (result: PromiseSettledResult<unknown>) =>
  result.status === 'rejected' ? (result.reason as Error).message : null

test.group('Someone leaves during a write', (group) => {
  let home: Family

  async function removeAll() {
    for (const table of TABLES) await db.from(table).delete()
  }

  group.each.setup(async () => {
    home = await family()
    return removeAll
  })

  /** Runs both, the second only once the first holds its locks and it waits for them */
  async function oneAfterTheOther(
    first: (options: Options) => Promise<unknown>,
    second: () => Promise<unknown>
  ) {
    const client = await db.transaction()
    try {
      await first({ client })
      const waiting = Promise.allSettled([second()])
      await waitForLocks(1)
      await client.commit()
      const [result] = await waiting
      return messageOf(result)
    } finally {
      if (!client.isCompleted) await client.rollback()
    }
  }

  const isGone = async () => {
    const { id: userId, householdId } = home.asBen
    const { leftAt } = await HouseholdMember.findByOrFail({ userId, householdId })
    return leftAt !== null
  }

  /** What an entry can change. The names of a cost change with the leaving itself. */
  const stored = async () => ({
    entries: await Transaction.query().orderBy('id').pojo(),
    balances: await Promise.all(
      [home.annBank, home.benBank, home.benCash].map(async ({ id }) => {
        const found = await findBalance(id)
        return found!.balance
      })
    ),
    loans: await db.from('loans').orderBy('id'),
    costs: await db.from('scheduled_items').count('* as total'),
  })

  /** Costs and rights that still name them */
  const leftOver = async () => {
    const { id } = home.ben
    const costs = await db
      .from('scheduled_items')
      .where('account_owner_id', id)
      .orWhere('personal_for_id', id)
    const rights = await AccountPermission.query().where('userId', id).orWhere('ownerId', id)
    return costs.length + rights.length
  }

  for (const { title, run, refused } of WRITES) {
    test(`${title} waits for that, and then finds them gone`, async ({ assert }) => {
      const before = await stored()

      const message = await oneAfterTheOther(
        ({ client }) => leave(home.asBen, { client }),
        () => run(home, {})
      )

      if (refused) {
        assert.match(message ?? 'It was saved', refused)
        assert.deepEqual(await stored(), before)
      } else {
        assert.isNull(message)
        const last = await Transaction.query().orderBy('id', 'desc').firstOrFail()
        assert.deepEqual([last.amount, last.personalForId], [700, null])
      }
      assert.isTrue(await isGone())
      assert.equal(await leftOver(), 0)
    })

    test(`${title} is saved first, and they leave after it`, async ({ assert }) => {
      const message = await oneAfterTheOther(
        (options) => run(home, options),
        async () => {
          await leave(home.asBen)
        }
      )

      assert.isNull(message)
      assert.isTrue(await isGone())
      assert.equal(await leftOver(), 0)
    })
  }

  /**
   * Without the locks of the services, so that only the trigger can keep the two apart.
   * The foreign key alone does not: it does not lock against a change of "left_at".
   */
  test('PostgreSQL alone keeps an entry and the leaving apart', async ({ assert }) => {
    const { ann, ben, annBank, food, asBen } = home
    const entry = (client?: TransactionClientContract) =>
      insertEntry(
        {
          ...{ type: 'expense', amount: 5, date: today(), categoryId: food.id },
          ...{ householdId: asBen.householdId, fromAccountId: annBank.id },
          ...{ createdBy: ann.id, personalForId: ben.id },
        },
        { client }
      )
    const end = (client?: TransactionClientContract) =>
      HouseholdMember.query({ client })
        .where({ userId: ben.id, householdId: asBen.householdId })
        .update({ left_at: new Date() })

    const refusedEntry = await oneAfterTheOther(
      ({ client }) => end(client).exec(),
      () => entry()
    )
    assert.match(refusedEntry ?? 'It was saved', DATABASE)

    await joinHousehold(asBen.householdId, ben)
    let isDone = false
    const refusedEnd = await oneAfterTheOther(
      async ({ client }) => {
        await entry(client)
        isDone = await isGone()
      },
      () => end().exec()
    )
    assert.isNull(refusedEnd)
    assert.isFalse(isDone)
    assert.isTrue(await isGone())
  })

  /**
   * The cost is given to them after the leaving has looked for such costs, and someone
   * who pays it holds it, and waits for the membership that the leaving has.
   */
  test('a cost that is given to them meanwhile, and is being paid, blocks nobody', async ({
    assert,
  }) => {
    const { water, food, ben, annBank, asBen, asAnn } = home
    const [person, change] = [await db.transaction(), await db.transaction()]
    try {
      await person.from('users').where('id', ben.id).forUpdate().select('id')
      const leaving = Promise.allSettled([leave(asBen)])
      await waitForLocks(1)
      await updateScheduledItem(water.id, costing('Water', food, null, ben.id), asAnn)
      await change.from('scheduled_items').where('id', water.id).forUpdate().select('id')
      await person.commit()
      await waitForLockOn('scheduled_items')

      await markPaid(water.id, paying(annBank.id), asAnn, { client: change })
      await change.commit()

      const [result] = await leaving
      assert.isNull(messageOf(result))
      assert.isTrue(await isGone())
      assert.equal(await leftOver(), 0)
      const paid = await Transaction.query().orderBy('id', 'desc').firstOrFail()
      assert.deepEqual([paid.amount, paid.personalForId], [700, ben.id])
    } finally {
      for (const client of [person, change]) if (!client.isCompleted) await client.rollback()
    }
  })

  test('two people who may use the accounts of each other leave at once', async ({ assert }) => {
    const { ben, cat, asBen, asCat, benBank } = home
    const catBank = await createAccount({ userId: cat.id })
    await setAccess(benBank.id, cat.id, ALL, asBen)
    await setAccess(catBank.id, ben.id, ALL, asCat)

    const message = await oneAfterTheOther(
      ({ client }) => leave(asBen, { client }),
      () => leave(asCat)
    )

    assert.isNull(message)
    assert.lengthOf(await AccountPermission.all(), 0)
  })

  test('being removed while leaving happens once', async ({ assert }) => {
    const message = await oneAfterTheOther(
      ({ client }) => leave(home.asBen, { client }),
      () => leave(home.asBen)
    )
    assert.equal(message, 'This person is not in this household')
  })

  test('the household cannot be passed on to someone who is leaving', async ({ assert }) => {
    const { household, ben, asBen } = home
    const passOn = (client?: TransactionClientContract) =>
      (client ?? db).from('households').where('id', household.id).update({ owner_id: ben.id })

    const late = await oneAfterTheOther(
      ({ client }) => leave(asBen, { client }),
      () => passOn()
    )
    assert.match(late ?? 'It was passed on', DATABASE)

    await joinHousehold(household.id, ben)
    const refused = await oneAfterTheOther(
      ({ client }) => passOn(client),
      () => leave(asBen)
    )
    assert.match(refused ?? 'They left', /The owner of a household cannot leave it/)
    assert.isFalse(await isGone())
  })

  test('opening the household waits, and finds it closed', async ({ assert }) => {
    const { household, ben, asBen } = home
    const message = await oneAfterTheOther(
      ({ client }) => leave(asBen, { client }),
      () => switchHousehold(household.id, ben)
    )
    assert.equal(message, 'You do not belong to this household')
    await ben.refresh()
    assert.isNull(ben.currentHouseholdId)
  })
})
