import type User from '#models/user'
import type Account from '#models/account'
import type Category from '#models/category'
import LimitCheck from '#models/limit_check'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { today } from '#utils/dates'
import {
  countCash,
  createEntry,
  deleteEntry,
  updateEntry,
  type EntryInput,
} from '#services/ledger/ledger_service'
import { createLoan } from '#services/loans/loan_service'
import { categoryTotals, contributions, monthTotals } from '#services/ledger/report_service'
import {
  createScheduledItem,
  listScheduledItems,
  markPaid,
  updateScheduledItem,
  type ScheduledItemInput,
} from '#services/planning/scheduled_item_service'
import { findEntryOrFail, recentEntries } from '#services/ledger/entry_query_service'
import ScheduledItemTransformer from '#transformers/scheduled_item_transformer'
import TransactionTransformer from '#transformers/transaction_transformer'
import { createOtherHousehold, createPerson, enter, memberFor } from '#tests/helpers/households'
import {
  createAccount,
  createCategory,
  giveAccess,
  insertEntry,
  loanColumns,
} from '#tests/helpers/ledger'
import { NOW } from '#tests/helpers/scheduled'
import LedgerException from '#exceptions/ledger_exception'
import ScheduledItemException from '#exceptions/scheduled_item_exception'

const UNKNOWN = 2_100_000_000
const NOT_HERE = 'This person is not in your household'

type Home = {
  ann: User
  ben: User
  cem: User
  dot: User
  annBank: Account
  benBank: Account
  food: Category
  salary: Category
  /** Of another household */
  stranger: User
}

/** Ann, ben, Cem and Dot, in one household, with a stranger in another */
async function makeHome(): Promise<Home> {
  const ann = await createPerson({ fullName: 'Ann' })
  const ben = await createPerson({ fullName: 'ben' })
  const cem = await createPerson({ fullName: 'Cem' })
  const dot = await createPerson({ fullName: 'Dot' })
  const { owner: stranger } = await createOtherHousehold()

  return {
    ann,
    ben,
    cem,
    dot,
    stranger,
    annBank: await createAccount({ userId: ann.id }),
    benBank: await createAccount({ userId: ben.id }),
    food: await createCategory({ name: 'Food' }),
    salary: await createCategory({ name: 'Salary', kind: 'income' }),
  }
}

const expense = (
  from: Account,
  category: Category,
  fields: { amount?: number; date?: string; personalForId?: number | null } = {}
): EntryInput => ({
  type: 'expense',
  amount: 100,
  date: '2026-03-15',
  note: null,
  fromAccountId: from.id,
  categoryId: category.id,
  ...fields,
})

const personOf = async ({ id }: { id: number }) => {
  const { personalForId } = await Transaction.findOrFail(id)
  return personalForId
}

/** Runs in a savepoint, because a failed statement would end the transaction of the test */
async function assertConstraint(assert: Assert, name: string, write: () => Promise<unknown>) {
  const savepoint = await db.transaction()
  try {
    await write()
  } catch (error) {
    const { constraint, message } = error as Error & { constraint?: string }
    assert.equal(constraint, name, message)
    return
  } finally {
    await savepoint.rollback()
  }
  assert.fail(`Expected "${name}" to refuse this`)
}

async function assertNotHere(assert: Assert, write: () => Promise<unknown>) {
  try {
    await write()
  } catch (error) {
    if (!(error instanceof LedgerException) && !(error instanceof ScheduledItemException))
      throw error
    assert.equal(error.field, 'personalForId')
    assert.equal(error.message, NOT_HERE)
    return
  }
  assert.fail('Expected the person to be refused')
}

test.group('Personal costs', (group) => {
  let home: Home

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await makeHome()
  })

  test('are refused by the database for anyone but a member, and on other types', async ({
    assert,
  }) => {
    const { ann, ben, stranger, annBank, benBank, food, salary } = home
    const row = (fields: Partial<Transaction>) => () =>
      insertEntry({
        type: 'expense',
        amount: 1,
        date: '2026-03-15',
        fromAccountId: annBank.id,
        categoryId: food.id,
        createdBy: ann.id,
        ...fields,
      })

    for (const personalForId of [stranger.id, UNKNOWN]) {
      await assertConstraint(
        assert,
        'transactions_personal_for_member_foreign',
        row({ personalForId })
      )
    }
    const others: Partial<Transaction>[] = [
      { type: 'income', fromAccountId: null, toAccountId: annBank.id, categoryId: salary.id },
      { type: 'transfer', toAccountId: benBank.id, categoryId: null },
      { type: 'loan', categoryId: null, ...(await loanColumns(ann)) },
    ]
    for (const fields of others) {
      // Without the person it is a row that the database takes
      await row(fields)()
      await assertConstraint(
        assert,
        'transactions_personal_for_check',
        row({ ...fields, personalForId: ben.id })
      )
    }

    for (const personalForId of [stranger.id, UNKNOWN]) {
      await assertConstraint(assert, 'scheduled_items_personal_for_member_foreign', () =>
        ScheduledItem.create({
          name: 'Phone',
          amount: 1,
          categoryId: food.id,
          frequency: 'monthly',
          anchorOn: '2026-03-15',
          nextDueOn: '2026-03-15',
          householdId: ann.currentHouseholdId!,
          createdBy: ann.id,
          personalForId,
        })
      )
    }
  })

  test('are the household’s unless said, and stay as they were when an update does not say', async ({
    assert,
  }) => {
    const { ann, ben, cem, annBank, food } = home
    const member = memberFor(ann)

    const shared = await createEntry(expense(annBank, food), member)
    assert.isNull(await personOf(shared))

    const entry = await createEntry(expense(annBank, food, { personalForId: ben.id }), member)
    assert.equal(await personOf(entry), ben.id)
    const update = (fields: Parameters<typeof expense>[2]) =>
      updateEntry(entry.id, expense(annBank, food, fields), member)

    await update({ amount: 200 })
    assert.equal(await personOf(entry), ben.id)
    await update({ personalForId: cem.id })
    assert.equal(await personOf(entry), cem.id)
    await update({ personalForId: null })
    assert.isNull(await personOf(entry))
    await update({})
    assert.isNull(await personOf(entry))
    // Also for oneself
    await update({ personalForId: ann.id })
    assert.equal(await personOf(entry), ann.id)
  })

  test('become nobody’s when the expense becomes income or a transfer', async ({ assert }) => {
    const { ann, ben, annBank, benBank, food, salary } = home
    const member = memberFor(ann)
    const details = { amount: 100, date: '2026-03-15', note: null }

    const changes: EntryInput[] = [
      { ...details, type: 'income', toAccountId: annBank.id, categoryId: salary.id },
      { ...details, type: 'transfer', fromAccountId: annBank.id, toAccountId: benBank.id },
    ]
    for (const change of changes) {
      const entry = await createEntry(expense(annBank, food, { personalForId: ben.id }), member)
      // Even when the person is sent along
      await updateEntry(entry.id, { ...change, personalForId: ben.id } as EntryInput, member)
      assert.isNull(await personOf(entry))

      await updateEntry(entry.id, expense(annBank, food), member)
      assert.isNull(await personOf(entry))
    }
  })

  test('are refused for someone from elsewhere like for someone unknown', async ({ assert }) => {
    const { ann, ben, stranger, annBank, food } = home
    const member = memberFor(ann)
    const entry = await createEntry(expense(annBank, food, { personalForId: ben.id }), member)
    const count = async () => {
      const all = await Transaction.all()
      return all.length
    }
    const before = await count()

    for (const personalForId of [stranger.id, UNKNOWN, 0, -1, 1.5, 3_000_000_000]) {
      const input = expense(annBank, food, { personalForId })
      await assertNotHere(assert, () => createEntry(input, member))
      await assertNotHere(assert, () => updateEntry(entry.id, input, member))
      await assertNotHere(assert, () => createScheduledItem(plan({ personalForId }), member))
    }
    assert.equal(await count(), before)
    assert.equal(await personOf(entry), ben.id)
  })

  test('count like any cost, and changing only the person alerts nobody again', async ({
    assert,
  }) => {
    const { ann, ben, annBank, food } = home
    const member = memberFor(ann)
    const entry = await createEntry(expense(annBank, food), member)
    const checks = async () => {
      const all = await LimitCheck.all()
      return all.length
    }
    const before = await checks()

    for (const personalForId of [ben.id, ann.id, null]) {
      await updateEntry(entry.id, expense(annBank, food, { personalForId }), member)
    }
    assert.equal(await checks(), before)

    await createEntry(expense(annBank, food, { personalForId: ben.id }), member)
    assert.equal(await checks(), before + 1)
    const { expense: spent } = await monthTotals(member, '2026-03')
    assert.equal(spent, 200)
  })

  test('do not include what a cash count finds missing', async ({ assert }) => {
    const { ann } = home
    const cash = await createAccount({ type: 'cash', userId: ann.id, openingBalance: 500 })

    const { entry } = await countCash({ accountId: cash.id, countedAmount: 300 }, memberFor(ann))

    assert.equal(entry!.type, 'expense')
    assert.isNull(await personOf(entry!))
  })

  const plan = (fields: Partial<ScheduledItemInput> = {}): ScheduledItemInput => ({
    name: 'Phone',
    amount: 100,
    categoryId: home.food.id,
    accountId: home.annBank.id,
    frequency: 'monthly',
    nextDueOn: '2026-01-31',
    note: null,
    ...fields,
  })

  test('are planned, and kept by an update that does not say', async ({ assert }) => {
    const { ann, ben, cem, stranger } = home
    const member = memberFor(ann)
    const person = async ({ id }: ScheduledItem) => {
      const { personalForId } = await ScheduledItem.findOrFail(id)
      return personalForId
    }

    const shared = await createScheduledItem(plan(), member, { now: NOW })
    assert.isNull(await person(shared))

    const item = await createScheduledItem(plan({ personalForId: ben.id }), member, { now: NOW })
    const update = (fields: Partial<ScheduledItemInput>) =>
      updateScheduledItem(item.id, plan(fields), member, { now: NOW })
    assert.equal(await person(item), ben.id)
    await update({ amount: 200 })
    assert.equal(await person(item), ben.id)
    await update({ personalForId: cem.id })
    assert.equal(await person(item), cem.id)
    for (const personalForId of [stranger.id, UNKNOWN]) {
      await assertNotHere(assert, () => update({ personalForId }))
    }
    assert.equal(await person(item), cem.id)
    await update({ personalForId: null })
    assert.isNull(await person(item))
  })

  test('are copied to the expense that pays them, which the plan does not change later', async ({
    assert,
  }) => {
    const { ann, ben, cem, annBank } = home
    const member = memberFor(ann)
    const item = await createScheduledItem(plan({ personalForId: ben.id }), member, { now: NOW })
    const pay = async (dueOn: string) => {
      // A payment has no person of its own, so one that is sent is passed over
      const input = { dueOn, amount: 100, date: '2026-02-01', fromAccountId: annBank.id }
      const { payment } = await markPaid(
        item.id,
        { ...input, personalForId: cem.id } as typeof input,
        member
      )
      return payment.transactionId!
    }

    const first = await pay('2026-01-31')
    assert.equal(await personOf({ id: first }), ben.id)

    await updateScheduledItem(
      item.id,
      plan({ personalForId: cem.id, nextDueOn: '2026-02-28' }),
      member,
      { now: NOW }
    )
    assert.equal(await personOf({ id: first }), ben.id)

    // Paid again after its expense was deleted, as the plan says now
    await deleteEntry(first, member)
    const again = await pay('2026-01-31')
    assert.equal(await personOf({ id: again }), cem.id)

    await updateScheduledItem(
      item.id,
      plan({ personalForId: null, nextDueOn: '2026-02-28' }),
      member,
      { now: NOW }
    )
    assert.equal(await personOf({ id: again }), cem.id)
    assert.isNull(await personOf({ id: await pay('2026-02-28') }))
  })

  test('are sent to the screens with the name of the person', async ({ assert }) => {
    const { ann, ben, annBank, food } = home
    const member = memberFor(ann)
    await createEntry(expense(annBank, food, { date: '2026-03-01' }), member)
    const mine = await createEntry(expense(annBank, food, { personalForId: ben.id }), member)
    await createScheduledItem(plan({ personalForId: ben.id }), member, { now: NOW })
    await createScheduledItem(plan({ name: 'Rent' }), member, { now: NOW })
    const named = { id: ben.id, name: 'ben' }

    const entries = await recentEntries(member, 10)
    const sent = entries.map((entry) => new TransactionTransformer(entry, new Set()).toObject())
    assert.deepEqual(
      sent.map(({ personalFor }) => personalFor),
      [{ ...named, former: false }, null]
    )
    const items = await listScheduledItems(member)
    assert.deepEqual(
      items.map((item) => new ScheduledItemTransformer(item).toObject().personalFor),
      [named, null]
    )
    const found = await findEntryOrFail(member, mine.id)
    assert.equal(found.personalForId, ben.id)
  })
})

test.group('Who paid', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('adds up what each member paid and what was spent on them', async ({ assert }) => {
    const { ann, ben, cem, dot, stranger, annBank, benBank, food, salary } = await makeHome()
    // Cem may record what is paid with ben's account, and ben uses it elsewhere too
    await giveAccess(benBank, cem, { spend: true })
    const rent = await createCategory({ name: 'Rent' })
    const { household: elsewhere } = await createOtherHousehold('Club')
    const benThere = await enter(await ben.refresh(), elsewhere)
    const thereFood = await createCategory({ name: 'Food', householdId: elsewhere.id })
    await createEntry(
      expense(benBank, thereFood, { amount: 5000, personalForId: ben.id }),
      memberFor(benThere)
    )
    await ben.merge({ currentHouseholdId: ann.currentHouseholdId }).save()

    const pay = (by: User, ...args: Parameters<typeof expense>) =>
      createEntry(expense(...args), memberFor(by))
    await pay(ann, annBank, food, { amount: 1000, date: '2026-03-01' })
    await pay(ann, annBank, rent, { amount: 200, date: '2026-03-31', personalForId: ben.id })
    await pay(ann, annBank, food, { amount: 5, personalForId: cem.id })
    await pay(cem, benBank, rent, { amount: 300 })
    await pay(ben, benBank, food, { amount: 50, personalForId: cem.id })
    await pay(ben, benBank, food, { amount: 70, personalForId: ben.id })
    // The days beside the month
    await pay(ann, annBank, food, { amount: 11, date: '2026-02-28' })
    await pay(ann, annBank, food, { amount: 13, date: '2026-04-01', personalForId: dot.id })
    // Not spending
    const details = { date: '2026-03-10', note: null }
    await createEntry(
      {
        ...details,
        type: 'transfer',
        amount: 9999,
        fromAccountId: annBank.id,
        toAccountId: benBank.id,
      },
      memberFor(ann)
    )
    await createEntry(
      {
        ...details,
        type: 'income',
        amount: 8888,
        toAccountId: annBank.id,
        categoryId: salary.id,
      },
      memberFor(ann)
    )
    await createLoan(
      {
        ...details,
        person: 'Friend',
        direction: 'lent',
        amount: 777,
        dueOn: null,
        accountId: annBank.id,
        predatesApp: false,
      },
      memberFor(ann)
    )

    // Ann paid 1000 for the household, and 200 (for ben) + 5 (for Cem) = 205 for people.
    // ben paid 300 for the household (recorded by Cem), and 50 + 70 = 120 for people.
    // Cem and Dot paid nothing. Spent on ben: 200 + 70 = 270. On Cem: 5 + 50 = 55.
    // Household 1300, personal 325, together 1625.
    const row = (person: User, figures: number[]) => {
      const [household, personal, total, spentOnThem] = figures
      const name = person.fullName!
      return {
        person: { id: person.id, name, former: false },
        household,
        personal,
        total,
        spentOnThem,
      }
    }
    const expected = {
      month: '2026-03',
      members: [
        row(ann, [1000, 205, 1205, 0]),
        row(ben, [300, 120, 420, 270]),
        row(cem, [0, 0, 0, 55]),
        row(dot, [0, 0, 0, 0]),
      ],
      totals: { household: 1300, personal: 325, total: 1625, spentOnThem: 325 },
    }
    for (const person of [ann, ben, cem, dot]) {
      assert.deepEqual(await contributions(memberFor(person), '2026-03'), expected)
    }
    const month = await monthTotals(memberFor(ann), '2026-03')
    const byCategory = await categoryTotals(memberFor(ann), '2026-03', 'expense')
    assert.deepEqual([month.expense, byCategory.total], [1625, 1625])

    // The other household has its own, with nothing of this one
    const there = await contributions({ id: ben.id, householdId: elsewhere.id }, '2026-03')
    assert.deepEqual(there.totals, {
      household: 0,
      personal: 5000,
      total: 5000,
      spentOnThem: 5000,
    })
    assert.notInclude(
      there.members.map(({ person }) => person.id),
      ann.id
    )
    assert.notInclude(
      expected.members.map(({ person }) => person.id),
      stranger.id
    )
  })

  test('has every member in a month without entries, by name and then id', async ({ assert }) => {
    const zoe = await createPerson({ fullName: 'zoe' })
    const first = await createPerson({ fullName: 'Sam' })
    const second = await createPerson({ fullName: 'sam' })
    const nameless = await createPerson({ fullName: null, email: 'mia@example.com' })

    const { members, totals } = await contributions(memberFor(zoe), today().slice(0, 7))

    assert.deepEqual(
      members.map(({ person }) => person),
      [
        { id: nameless.id, name: 'mia@example.com', former: false },
        { id: first.id, name: 'Sam', former: false },
        { id: second.id, name: 'sam', former: false },
        { id: zoe.id, name: 'zoe', former: false },
      ]
    )
    assert.isTrue(members.every(({ total, spentOnThem }) => total === 0 && spentOnThem === 0))
    assert.deepEqual(totals, { household: 0, personal: 0, total: 0, spentOnThem: 0 })
  })
})
