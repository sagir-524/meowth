import Budget from '#models/budget'
import Category from '#models/category'
import CategoryLimit from '#models/category_limit'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  STARTER_EXPENSE,
  STARTER_INCOME,
  addStarterCategories,
  archiveCategory,
  categoryOverview,
  createCategory as addCategory,
  deleteCategory,
  findCategoryOrFail,
  restoreCategory,
  updateCategory,
} from '#services/planning/category_service'
import {
  budgetOverview,
  clearMonthLimit,
  limitStatuses,
  setDefaultLimit,
  setMonthLimit,
} from '#services/planning/budget_service'
import { createHousehold } from '#services/households/household_service'
import { countCash, createEntry, updateEntry } from '#services/ledger/ledger_service'
import { runLimitCheck } from '#services/planning/limit_check_service'
import {
  createScheduledItem,
  markPaid,
  updateScheduledItem,
} from '#services/planning/scheduled_item_service'
import { entryFormOptions, filterOptions } from '#services/ledger/entry_options_service'
import { currentMonth, today } from '#utils/dates'
import LimitCheck from '#models/limit_check'
import {
  createOtherHousehold,
  createPerson,
  memberFor,
  removePeople,
} from '#tests/helpers/households'
import { createAccount, createCategory } from '#tests/helpers/ledger'
import BudgetException from '#exceptions/budget_exception'
import CategoryException from '#exceptions/category_exception'
import LedgerException from '#exceptions/ledger_exception'
import ScheduledItemException from '#exceptions/scheduled_item_exception'

const BUILT_IN = ['bank_charges', 'unrecorded_cash_expense', 'unrecorded_cash_income']

/** Two households with a "Food" each, and in it "Groceries" */
async function twoHouseholds() {
  const person = await createPerson()
  const { household, owner } = await createOtherHousehold()
  const mine = memberFor(person)
  const theirs = memberFor(owner)

  const food = await createCategory({ name: 'Food' })
  const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
  const otherFood = await createCategory({ name: 'Food', householdId: household.id })
  const otherGroceries = await createCategory({
    name: 'Groceries',
    parentId: otherFood.id,
    householdId: household.id,
  })
  const cash = await createAccount({ type: 'cash', userId: person.id, openingBalance: 10_000 })
  const otherCash = await createAccount({ type: 'cash', userId: owner.id, openingBalance: 10_000 })

  return {
    person,
    owner,
    mine,
    theirs,
    food,
    groceries,
    otherFood,
    otherGroceries,
    cash,
    otherCash,
  }
}

const spend = (fromAccountId: number, categoryId: number, amount = 100) => ({
  type: 'expense' as const,
  amount,
  date: today(),
  note: null,
  fromAccountId,
  categoryId,
})

/** Everything about categories and their limits, to prove that nothing changed */
async function snapshot() {
  const rows = async (table: string) => db.from(table).select('*').orderBy('id')

  return [await rows('categories'), await rows('category_limits'), await rows('budgets')]
}

const refused = async (write: () => Promise<unknown>) => {
  try {
    await write()
  } catch (error) {
    return error as Error & { field?: string; code?: string }
  }
  throw new Error('Expected a refusal')
}

test.group('Categories of two households', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('a new household starts with the built-in categories', async ({ assert }) => {
    const person = await createPerson({ household: null })

    const { id } = await createHousehold({ name: 'New' }, person)

    const rows = await Category.query().where('householdId', id).orderBy('id')
    assert.deepEqual(
      rows.map(({ systemKey, name, kind, parentId }) => [systemKey, name, kind, parentId]),
      [
        ['bank_charges', 'Bank charges', 'expense', null],
        ['unrecorded_cash_expense', 'Unrecorded cash', 'expense', null],
        ['unrecorded_cash_income', 'Unrecorded cash', 'income', null],
      ]
    )
  })

  test('each lists only its own', async ({ assert }) => {
    const { mine, theirs, food, otherFood, person } = await twoHouseholds()

    for (const [member, own, foreign] of [
      [mine, food, otherFood],
      [theirs, otherFood, food],
    ] as const) {
      const rows = await categoryOverview(member)
      const ids = rows.map((row) => row.category.id)
      assert.include(ids, own.id)
      assert.notInclude(ids, foreign.id)
      assert.lengthOf(ids, BUILT_IN.length + 2)
    }

    const form = await entryFormOptions(memberFor(person))
    const filters = await filterOptions(mine)
    for (const categories of [form.categories, filters.categories]) {
      assert.lengthOf(categories, BUILT_IN.length + 2)
      assert.notInclude(
        categories.map(({ id }) => id),
        otherFood.id
      )
    }
  })

  test('refuses every change of a category of another household', async ({ assert }) => {
    const { mine, theirs, otherFood, otherGroceries } = await twoHouseholds()
    const archived = await createCategory({ name: 'Old', householdId: theirs.householdId })
    await archiveCategory(theirs, archived.id)
    const before = await snapshot()

    // As for an id that does not exist
    for (const write of [
      () => findCategoryOrFail(mine, otherFood.id),
      () => updateCategory(mine, otherFood.id, { name: 'Mine' }),
      () => updateCategory(mine, otherGroceries.id, { name: 'Mine' }),
      () => archiveCategory(mine, otherFood.id),
      () => restoreCategory(mine, archived.id),
      () => deleteCategory(mine, otherGroceries.id),
    ]) {
      const error = await refused(write)
      assert.equal(error.code, 'E_ROW_NOT_FOUND')
    }
    assert.deepEqual(await snapshot(), before)
  })

  test('cannot put a category under a parent of another household', async ({ assert }) => {
    const { mine, food, otherFood } = await twoHouseholds()
    const spare = await createCategory({ name: 'Spare' })
    const before = await snapshot()

    for (const write of [
      () => addCategory(mine, { name: 'Sub', kind: 'expense', parentId: otherFood.id }),
      () => updateCategory(mine, spare.id, { name: 'Spare', parentId: otherFood.id }),
    ]) {
      const error = await refused(write)
      assert.instanceOf(error, CategoryException)
      assert.equal(error.field, 'parentId')
      assert.equal(error.message, 'This category does not exist')
    }
    assert.deepEqual(await snapshot(), before)

    // The same name is free in each household, and taken within one
    await addCategory(mine, { name: 'Meat', kind: 'expense', parentId: food.id })
    const taken = await refused(() => addCategory(mine, { name: 'food', kind: 'expense' }))
    assert.equal(taken.field, 'name')
  })

  test('the database refuses a parent of another household', async ({ assert }) => {
    const { mine, otherFood } = await twoHouseholds()

    const error = await refused(() =>
      createCategory({ name: 'Sub', parentId: otherFood.id, householdId: mine.householdId })
    )

    assert.equal((error as { constraint?: string }).constraint, 'categories_parent_foreign')
  })

  test('limits of one household do not touch the other', async ({ assert }) => {
    const { mine, theirs, person, owner, food, otherFood, cash, otherCash } = await twoHouseholds()
    const month = currentMonth()
    await setDefaultLimit(mine, food.id, 1_000)
    await setDefaultLimit(theirs, otherFood.id, 5_000)
    await createEntry(spend(cash.id, food.id, 700), memberFor(person))
    await createEntry(spend(otherCash.id, otherFood.id, 300), memberFor(owner))

    for (const [member, category, limit, spent] of [
      [mine, food, 1_000, 700],
      [theirs, otherFood, 5_000, 300],
    ] as const) {
      const overview = await budgetOverview(member, month)
      const rows = overview.categories.filter((row) => row.name === 'Food')
      assert.lengthOf(rows, 1)
      assert.include(rows[0], { categoryId: category.id, limit, spent })
      assert.include(overview.totals, { limit, spent, expense: spent })
      assert.equal(overview.savings.net, -spent)
      const statuses = await limitStatuses(member, category.id, month)
      assert.lengthOf(statuses, 1)
    }
  })

  test('refuses every limit of a category of another household', async ({ assert }) => {
    const { mine, theirs, otherFood } = await twoHouseholds()
    const month = currentMonth()
    await setDefaultLimit(theirs, otherFood.id, 5_000)
    await setMonthLimit(theirs, otherFood.id, month, 6_000)
    const before = await snapshot()

    for (const write of [
      () => setDefaultLimit(mine, otherFood.id, 1),
      () => setDefaultLimit(mine, otherFood.id, null),
      () => setMonthLimit(mine, otherFood.id, month, 1),
      () => setMonthLimit(mine, otherFood.id, month, null),
      () => clearMonthLimit(mine, otherFood.id, month),
    ]) {
      const error = await refused(write)
      assert.instanceOf(error, BudgetException)
      assert.equal(error.field, 'categoryId')
      assert.equal(error.message, 'This category does not exist')
    }
    assert.deepEqual(await limitStatuses(mine, otherFood.id, month), [])
    assert.deepEqual(await snapshot(), before)
    assert.lengthOf(await CategoryLimit.all(), 1)
    assert.lengthOf(await Budget.all(), 1)
  })

  test('entries take only a category of their household', async ({ assert }) => {
    const { mine, food, otherFood, cash } = await twoHouseholds()
    const entry = await createEntry(spend(cash.id, food.id), mine)

    for (const write of [
      () => createEntry(spend(cash.id, otherFood.id), mine),
      () => updateEntry(entry.id, spend(cash.id, otherFood.id), mine),
    ]) {
      const error = await refused(write)
      assert.instanceOf(error, LedgerException)
      assert.equal(error.field, 'categoryId')
      assert.equal(error.message, 'This category does not exist')
    }
    await entry.refresh()
    assert.equal(entry.categoryId, food.id)
    assert.lengthOf(await Transaction.all(), 1)
  })

  test('a cash count uses the built-in category of its household', async ({ assert }) => {
    const { mine, theirs, cash, otherCash } = await twoHouseholds()

    for (const [member, account] of [
      [mine, cash],
      [theirs, otherCash],
    ] as const) {
      for (const [countedAmount, key] of [
        [9_000, 'unrecorded_cash_expense'],
        [9_500, 'unrecorded_cash_income'],
      ] as const) {
        const { entry } = await countCash({ accountId: account.id, countedAmount }, member)
        const category = await Category.findOrFail(entry!.categoryId!)
        assert.equal(category.systemKey, key)
        assert.equal(category.householdId, member.householdId)
      }
    }
  })

  test('scheduled costs take only a category of their household', async ({ assert }) => {
    const { mine, food, otherFood, cash } = await twoHouseholds()
    const input = {
      name: 'Rent',
      amount: 100,
      categoryId: food.id,
      accountId: cash.id,
      frequency: 'monthly' as const,
      nextDueOn: today(),
      note: null,
    }
    const item = await createScheduledItem(input, mine)

    for (const write of [
      () => createScheduledItem({ ...input, categoryId: otherFood.id }, mine),
      () => updateScheduledItem(item.id, { ...input, categoryId: otherFood.id }, mine),
    ]) {
      const error = await refused(write)
      assert.instanceOf(error, ScheduledItemException)
      assert.equal(error.field, 'categoryId')
      assert.equal(error.message, 'This category does not exist')
    }

    // Paid from the other household, which does not have the category
    const { theirs } = { theirs: { id: mine.id, householdId: otherFood.householdId } }
    const error = await refused(() =>
      markPaid(
        item.id,
        { dueOn: today(), amount: 100, date: today(), fromAccountId: cash.id },
        theirs
      )
    )
    assert.instanceOf(error, ScheduledItemException)
    assert.lengthOf(await Transaction.all(), 0)
  })

  test('the worker checks the limits of the household of the expense', async ({ assert }) => {
    const { theirs, owner, otherFood, otherCash } = await twoHouseholds()
    await setDefaultLimit(theirs, otherFood.id, 100)
    await createEntry(spend(otherCash.id, otherFood.id, 100), memberFor(owner))
    const check = await LimitCheck.query().firstOrFail()

    const alerts = await runLimitCheck(check.id)

    assert.deepEqual(
      alerts.map((alert) => alert.categoryId),
      [otherFood.id]
    )
  })

  test('adds the starter set to each on its own', async ({ assert }) => {
    const { mine, theirs } = await twoHouseholds()
    await db.from('categories').whereNull('system_key').whereNotNull('parent_id').delete()
    await db.from('categories').whereNull('system_key').delete()
    const count =
      STARTER_EXPENSE.reduce((sum, { children = [] }) => sum + 1 + children.length, 0) +
      STARTER_INCOME.length

    assert.equal(await addStarterCategories(mine), count)
    assert.equal(await addStarterCategories(theirs), count)

    for (const member of [mine, theirs]) {
      const rows = await categoryOverview(member)
      assert.lengthOf(rows, count + BUILT_IN.length)
      await assert.rejects(() => addStarterCategories(member), /already exist/)
    }
  })
})

/* Real transactions, so that the two can overlap */
test.group('Categories of two households, at the same time', (group) => {
  const people: number[] = []

  group.each.teardown(async () => {
    await removePeople(...people.splice(0))
  })

  test('both add the starter set', async ({ assert }) => {
    const first = await createPerson({ household: null })
    const second = await createPerson({ household: null })
    people.push(first.id, second.id)
    const households = [
      await createHousehold({ name: 'First' }, first),
      await createHousehold({ name: 'Second' }, second),
    ]

    const results = await Promise.allSettled(
      households.map(({ id }) => addStarterCategories({ householdId: id }))
    )

    assert.deepEqual(
      results.map(({ status }) => status),
      ['fulfilled', 'fulfilled']
    )
    // Accounts hold on to their owners
    await db.from('accounts').whereIn('user_id', people).delete()
  })
})
