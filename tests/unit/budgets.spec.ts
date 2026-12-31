import type Account from '#models/account'
import type Category from '#models/category'
import Budget from '#models/budget'
import CategoryLimit from '#models/category_limit'
import SavingsTarget from '#models/savings_target'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  budgetOverview,
  clearMonthLimit,
  limitStatuses,
  savingsTarget,
  setDefaultLimit,
  setMonthLimit,
  setSavingsTarget,
} from '#services/planning/budget_service'
import {
  archiveCategory,
  createCategory as addCategory,
  deleteCategory,
  restoreCategory,
  updateCategory,
} from '#services/planning/category_service'
import { createEntry } from '#services/ledger/ledger_service'
import { MAX_AMOUNT } from '#utils/money'
import { currentMonth } from '#utils/dates'
import { monthTotals } from '#services/ledger/report_service'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
  loanColumns,
  insertEntry,
} from '#tests/helpers/ledger'
import { removePeople, defaultHousehold, memberFor } from '#tests/helpers/households'
import type { Member } from '#services/households/member'
import BudgetException from '#exceptions/budget_exception'
import type { BudgetField } from '#exceptions/budget_exception'

/**
 * The first person, who owns the accounts that "createAccount" makes, in the
 * household that "createCategory" and "createPerson" use. Set before each test.
 */
let ours: Member

async function inOurHousehold() {
  const { id, ownerId } = await defaultHousehold()
  ours = { id: ownerId, householdId: id }
}

const MONTH = '2026-03'

/** A "now" in the middle of a month, for changes to defaults */
const during = (month: string) => ({ now: new Date(`${month}-15T06:00:00Z`) })

async function assertRefused(
  assert: Assert,
  field: BudgetField,
  message: RegExp,
  write: () => Promise<unknown>
) {
  try {
    await write()
  } catch (error) {
    if (!(error instanceof BudgetException)) throw error
    assert.equal(error.field, field)
    assert.match(error.message, message)
    return
  }
  assert.fail('Expected a BudgetException')
}

/** Expects a database constraint to refuse a write, in a savepoint */
async function assertConstraint(assert: Assert, constraint: string, write: () => Promise<unknown>) {
  const savepoint = await db.transaction()
  try {
    await write()
  } catch (error) {
    const { constraint: refusedBy, message } = error as Error & { constraint?: string }
    assert.equal(refusedBy, constraint, message)
    return
  } finally {
    await savepoint.rollback()
  }
  assert.fail(`Expected "${constraint}" to refuse this`)
}

async function spender() {
  const person = await createPerson()
  const cash = await createAccount({ type: 'cash', openingBalance: 100_000 })
  const spend = async (category: Category, amount: number, month = MONTH, from: Account = cash) => {
    await giveAccess(from, person, { spend: true })
    return createEntry(
      {
        type: 'expense',
        amount,
        date: `${month}-15`,
        note: null,
        fromAccountId: from.id,
        categoryId: category.id,
      },
      memberFor(person)
    )
  }

  return { person, cash, spend }
}

/** A category of the overview, wherever it is, or undefined if it is left out */
async function find(category: Category, month = MONTH) {
  const { categories } = await budgetOverview(ours, month)

  return categories
    .flatMap((top) => [top, ...top.subcategories])
    .find((each) => each.categoryId === category.id)
}

/** The limit of a category in each month, and where it comes from */
async function limits(category: Category, months: string[]) {
  const found = []
  for (const month of months) {
    const row = await find(category, month)
    found.push([month, row?.limit, row?.source])
  }

  return found
}

/**
 * March 2026 of a small household, in paisa:
 *
 *   Food         limit 10,000   1,000 on itself + 2,500 + 4,000 = 7,500   saved 2,500
 *     Groceries  limit  3,000   2,500                                    saved   500
 *     Eating out limit  3,500   4,000                                    saved  -500
 *   Home         no limit         700 on itself + 5,000 + 300 = 6,000
 *     Rent       limit  5,000   5,000                                    saved     0
 *     Repairs    no limit         300
 *   Transport    limit  2,000   2,600                                    saved  -600
 *   Gifts        no limit         950
 *
 * Spent: 7,500 + 6,000 + 2,600 + 950 = 17,050. Food's limit covers its
 * subcategories. Home has none, so Rent counts for itself:
 *
 *   limits       10,000 + 5,000 + 2,000 = 17,000
 *   spent         7,500 + 5,000 + 2,600 = 15,100   saved 1,900
 *   under none     700 + 300 + 950      =  1,950   (15,100 + 1,950 = 17,050)
 *
 * Earned 30,000, so the net is 12,950.
 */
async function household() {
  const { person, cash, spend } = await spender()
  const bank = await createAccount({ openingBalance: 1_000_000 })
  const card = await createAccount(cardFields)
  const food = await createCategory({ name: 'Food' })
  const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
  const eatingOut = await createCategory({ name: 'Eating out', parentId: food.id })
  const home = await createCategory({ name: 'Home' })
  const rent = await createCategory({ name: 'Rent', parentId: home.id })
  const repairs = await createCategory({ name: 'Repairs', parentId: home.id })
  const transport = await createCategory({ name: 'Transport' })
  const gifts = await createCategory({ name: 'Gifts' })
  const salary = await createCategory({ name: 'Salary', kind: 'income' })

  await setDefaultLimit(ours, food.id, 10_000, during(MONTH))
  await setDefaultLimit(ours, groceries.id, 3_000, during(MONTH))
  await setDefaultLimit(ours, eatingOut.id, 3_500, during(MONTH))
  await setDefaultLimit(ours, rent.id, 5_000, during(MONTH))
  await setDefaultLimit(ours, transport.id, 2_000, during(MONTH))

  await spend(food, 1_000)
  await spend(groceries, 2_500, MONTH, card)
  await spend(eatingOut, 4_000)
  await spend(home, 700)
  await spend(rent, 5_000, MONTH, bank)
  await spend(repairs, 300)
  await spend(transport, 2_600)
  await spend(gifts, 950)
  await createEntry(
    {
      type: 'income',
      amount: 30_000,
      date: `${MONTH}-01`,
      note: null,
      toAccountId: bank.id,
      categoryId: salary.id,
    },
    memberFor(person)
  )

  return {
    ...{ person, cash, bank, card, spend },
    ...{ food, groceries, eatingOut, home, rent, repairs, transport, gifts, salary },
  }
}

const TOTALS = { limit: 17_000, spent: 15_100, saved: 1_900, unlimited: 1_950, expense: 17_050 }

test.group('Budget service, a month', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('shows every limit beside what was spent', async ({ assert }) => {
    await household()

    const { month, categories } = await budgetOverview(ours, MONTH)
    const line = (each: (typeof categories)[number]['subcategories'][number]) => [
      each.name,
      each.limit,
      each.source,
      each.spent,
      each.saved,
      each.reached,
    ]

    assert.equal(month, MONTH)
    assert.deepEqual(
      categories.map((top) => [...line(top), top.subcategories.map(line)]),
      [
        ['Bank charges', null, null, 0, null, false, []],
        [
          ...['Food', 10_000, 'default', 7_500, 2_500, false],
          [
            ['Eating out', 3_500, 'default', 4_000, -500, true],
            ['Groceries', 3_000, 'default', 2_500, 500, false],
          ],
        ],
        ['Gifts', null, null, 950, null, false, []],
        [
          ...['Home', null, null, 6_000, null, false],
          [
            ['Rent', 5_000, 'default', 5_000, 0, true],
            ['Repairs', null, null, 300, null, false],
          ],
        ],
        ['Transport', 2_000, 'default', 2_600, -600, true, []],
        ['Unrecorded cash', null, null, 0, null, false, []],
      ]
    )
  })

  test('adds up without counting a parent and its subcategories twice', async ({ assert }) => {
    const { food, home } = await household()
    const { totals } = await budgetOverview(ours, MONTH)
    const { expense } = await monthTotals(ours, MONTH)

    assert.deepEqual(totals, TOTALS)
    assert.equal(totals.expense, expense)
    assert.equal(totals.spent + totals.unlimited, expense)

    // Without Food's own limit, its subcategories count: limits 3,000 + 3,500 +
    // 5,000 + 2,000, spent 2,500 + 4,000 + 5,000 + 2,600
    await setMonthLimit(ours, food.id, MONTH, null)
    const withoutFood = await budgetOverview(ours, MONTH)
    assert.deepEqual(withoutFood.totals, {
      limit: 13_500,
      spent: 14_100,
      saved: -600,
      unlimited: 2_950,
      expense: 17_050,
    })

    // With a limit on Home, Rent's no longer counts: limits 3,000 + 3,500 +
    // 6,500 + 2,000, spent 2,500 + 4,000 + 6,000 + 2,600
    await setMonthLimit(ours, home.id, MONTH, 6_500)
    const withHome = await budgetOverview(ours, MONTH)
    assert.deepEqual(withHome.totals, {
      limit: 15_000,
      spent: 15_100,
      saved: -100,
      unlimited: 1_950,
      expense: 17_050,
    })
  })

  test('does not count transfers, card payments and loans', async ({ assert }) => {
    const { person, bank, cash, card } = await household()
    const before = await budgetOverview(ours, MONTH)
    const details = { date: `${MONTH}-20`, note: null, amount: 9_000 }

    await createEntry(
      { ...details, type: 'transfer', fromAccountId: bank.id, toAccountId: cash.id },
      memberFor(person)
    )
    await createEntry(
      { ...details, type: 'transfer', fromAccountId: bank.id, toAccountId: card.id },
      memberFor(person)
    )
    for (const side of [{ fromAccountId: cash.id }, { toAccountId: cash.id }]) {
      await insertEntry({
        type: 'loan',
        amount: 9_000,
        date: `${MONTH}-20`,
        createdBy: person.id,
        ...side,
        ...(await loanColumns(person)),
      })
    }

    assert.deepEqual(await budgetOverview(ours, MONTH), before)
  })

  test('a limit is reached at exactly its amount')
    .with([
      { spent: 4_999, saved: 1, reached: false },
      { spent: 5_000, saved: 0, reached: true },
      { spent: 5_001, saved: -1, reached: true },
    ])
    .run(async ({ assert }, { spent, saved, reached }) => {
      const { spend } = await spender()
      const rent = await createCategory({ name: 'Rent' })
      await setMonthLimit(ours, rent.id, MONTH, 5_000)
      await spend(rent, spent)

      assert.deepInclude(await find(rent), { spent, saved, reached })
      assert.deepEqual(await limitStatuses(ours, rent.id, MONTH), [
        { categoryId: rent.id, name: 'Rent', limit: 5_000, spent, reached },
      ])
    })

  test('a moved subcategory takes its limit and spending along', async ({ assert }) => {
    const { groceries, home } = await household()
    await updateCategory(ours, groceries.id, { name: 'Groceries', parentId: home.id })

    const { categories, totals } = await budgetOverview(ours, MONTH)
    const top = (name: string) => categories.find((each) => each.name === name)!

    // Food 7,500 - 2,500, and Home 6,000 + 2,500
    assert.deepInclude(top('Food'), { spent: 5_000, saved: 5_000 })
    assert.deepInclude(top('Home'), { spent: 8_500, limit: null })
    assert.deepEqual(
      top('Home').subcategories.map(({ name, limit, spent }) => [name, limit, spent]),
      [
        ['Groceries', 3_000, 2_500],
        ['Rent', 5_000, 5_000],
        ['Repairs', null, 300],
      ]
    )
    // Limits 10,000 + 3,000 + 5,000 + 2,000, spent 5,000 + 2,500 + 5,000 + 2,600
    assert.deepEqual(totals, {
      limit: 20_000,
      spent: 15_100,
      saved: 4_900,
      unlimited: 1_950,
      expense: 17_050,
    })
  })

  test('shows archived categories only in months with spending', async ({ assert }) => {
    const { food, groceries, transport } = await household()
    await archiveCategory(ours, food.id)
    await archiveCategory(ours, transport.id)

    assert.deepInclude(await find(food), { archived: true, limit: 10_000, spent: 7_500 })
    assert.deepInclude(await find(groceries), { archived: true, limit: 3_000, spent: 2_500 })
    assert.deepInclude(await find(transport), { archived: true, saved: -600 })
    const march = await budgetOverview(ours, MONTH)
    assert.deepEqual(march.totals, TOTALS)

    // Only Rent is left with a limit
    assert.isUndefined(await find(food, '2026-04'))
    assert.isUndefined(await find(groceries, '2026-04'))
    const april = await budgetOverview(ours, '2026-04')
    assert.deepEqual(april.totals, {
      limit: 5_000,
      spent: 0,
      saved: 5_000,
      unlimited: 0,
      expense: 0,
    })
  })

  test('a month without anything has zeros', async ({ assert }) => {
    const { totals, savings } = await budgetOverview(ours, MONTH)

    assert.deepEqual(totals, { limit: 0, spent: 0, saved: 0, unlimited: 0, expense: 0 })
    assert.deepEqual(savings, { target: null, net: 0, difference: null, reached: false })
  })
})

test.group('Budget service, limits', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('a changed default leaves earlier months alone', async ({ assert }) => {
    const food = await createCategory()
    await setDefaultLimit(ours, food.id, 10_000, during('2026-02'))
    await setDefaultLimit(ours, food.id, 12_000, during('2026-04'))

    assert.deepEqual(await limits(food, ['2026-01', '2026-02', '2026-03', '2026-04', '2027-01']), [
      ['2026-01', null, null],
      ['2026-02', 10_000, 'default'],
      ['2026-03', 10_000, 'default'],
      ['2026-04', 12_000, 'default'],
      ['2027-01', 12_000, 'default'],
    ])
  })

  test('a default changed twice in a month keeps the last value', async ({ assert }) => {
    const food = await createCategory()
    await setDefaultLimit(ours, food.id, 10_000, during(MONTH))
    await setDefaultLimit(ours, food.id, 11_000, during(MONTH))

    const rows = await CategoryLimit.query().where('categoryId', food.id)
    assert.deepEqual(
      rows.map(({ fromMonth, amount }) => [fromMonth, amount]),
      [[MONTH, 11_000]]
    )
  })

  test('a removed default stays in earlier months, and can come back', async ({ assert }) => {
    const food = await createCategory()
    await setDefaultLimit(ours, food.id, 10_000, during('2026-01'))
    await setDefaultLimit(ours, food.id, null, during('2026-03'))
    await setDefaultLimit(ours, food.id, 8_000, during('2026-05'))

    assert.deepEqual(await limits(food, ['2026-02', '2026-03', '2026-04', '2026-05']), [
      ['2026-02', 10_000, 'default'],
      ['2026-03', null, null],
      ['2026-04', null, null],
      ['2026-05', 8_000, 'default'],
    ])
  })

  test('a default starts in the current month of Bangladesh', async ({ assert }) => {
    const food = await createCategory()
    const rent = await createCategory()

    // 23:59 on 31 March and 00:00 on 1 April in Dhaka
    await setDefaultLimit(ours, food.id, 1_000, { now: new Date('2026-03-31T17:59:00Z') })
    await setDefaultLimit(ours, rent.id, 1_000, { now: new Date('2026-03-31T18:00:00Z') })

    assert.deepEqual(await limits(food, ['2026-03']), [['2026-03', 1_000, 'default']])
    assert.deepEqual(await limits(rent, ['2026-03', '2026-04']), [
      ['2026-03', null, null],
      ['2026-04', 1_000, 'default'],
    ])
  })

  test('without a "now", a default starts this month', async ({ assert }) => {
    const food = await createCategory()
    const before = currentMonth()
    await setDefaultLimit(ours, food.id, 1_000)
    await setSavingsTarget(ours, 2_000)

    const limit = await CategoryLimit.findByOrFail('categoryId', food.id)
    const target = await SavingsTarget.query().firstOrFail()
    // Both sides of midnight, should the month end during this test
    assert.include([before, currentMonth()], limit.fromMonth)
    assert.include([before, currentMonth()], target.fromMonth)
  })

  test('an override replaces the default in one month, past or future', async ({ assert }) => {
    const food = await createCategory()
    const months = ['2026-01', '2026-02', '2026-03', '2099-12', '2100-01']
    await setDefaultLimit(ours, food.id, 10_000, during('2026-03'))
    await setMonthLimit(ours, food.id, '2026-02', 7_000)
    await setMonthLimit(ours, food.id, '2099-12', 20_000)

    assert.deepEqual(await limits(food, months), [
      ['2026-01', null, null],
      ['2026-02', 7_000, 'override'],
      ['2026-03', 10_000, 'default'],
      ['2099-12', 20_000, 'override'],
      ['2100-01', 10_000, 'default'],
    ])
  })

  test('an override can be "no limit", changed and cleared', async ({ assert }) => {
    const { spend } = await spender()
    const food = await createCategory()
    await spend(food, 12_000)
    await setDefaultLimit(ours, food.id, 10_000, during(MONTH))

    await setMonthLimit(ours, food.id, MONTH, 15_000)
    assert.deepInclude(await find(food), {
      limit: 15_000,
      source: 'override',
      defaultLimit: 10_000,
      saved: 3_000,
      reached: false,
    })

    await setMonthLimit(ours, food.id, MONTH, null)
    assert.deepInclude(await find(food), {
      limit: null,
      source: 'override',
      defaultLimit: 10_000,
      saved: null,
      reached: false,
    })
    assert.deepEqual(await limitStatuses(ours, food.id, MONTH), [])

    // A new default does not touch the override
    await setDefaultLimit(ours, food.id, 11_000, during(MONTH))
    assert.deepEqual(await limits(food, [MONTH]), [[MONTH, null, 'override']])

    await clearMonthLimit(ours, food.id, MONTH)
    await clearMonthLimit(ours, food.id, MONTH)
    assert.deepInclude(await find(food), {
      limit: 11_000,
      source: 'default',
      saved: -1_000,
      reached: true,
    })
  })

  test('built-in categories can have a limit', async ({ assert }) => {
    const { categories } = await budgetOverview(ours, MONTH)
    const { categoryId } = categories.find(({ name }) => name === 'Bank charges')!
    await setMonthLimit(ours, categoryId, MONTH, 500)

    const [status] = await limitStatuses(ours, categoryId, MONTH)
    assert.deepInclude(status, { name: 'Bank charges', limit: 500, spent: 0, reached: false })
  })

  test('refuses income categories and missing ones', async ({ assert }) => {
    const salary = await createCategory({ kind: 'income' })

    for (const [id, message] of [
      [salary.id, /Only expense categories/],
      [0, /does not exist/],
      [2_147_483_647, /does not exist/],
      [2_147_483_648, /does not exist/],
      [Number.NaN, /does not exist/],
    ] as const) {
      const refused = (write: () => Promise<unknown>) =>
        assertRefused(assert, 'categoryId', message, write)
      await refused(() => setDefaultLimit(ours, id, 1_000))
      await refused(() => setMonthLimit(ours, id, MONTH, 1_000))
      await refused(() => clearMonthLimit(ours, id, MONTH))
      assert.deepEqual(await limitStatuses(ours, id, MONTH), [])
    }
  })

  test('refuses amounts that are not a limit', async ({ assert }) => {
    const { id } = await createCategory()

    for (const [amount, message] of [
      [0, /greater than zero/],
      [-1, /greater than zero/],
      [10.5, /greater than zero/],
      [Number.NaN, /greater than zero/],
      [MAX_AMOUNT + 1, /too large/],
    ] as const) {
      const refused = (write: () => Promise<unknown>) =>
        assertRefused(assert, 'amount', message, write)
      await refused(() => setDefaultLimit(ours, id, amount))
      await refused(() => setMonthLimit(ours, id, MONTH, amount))
      await refused(() => setSavingsTarget(ours, amount))
    }

    await setMonthLimit(ours, id, MONTH, MAX_AMOUNT)
    const [status] = await limitStatuses(ours, id, MONTH)
    assert.strictEqual(status.limit, MAX_AMOUNT)
  })

  test('refuses text that is not a month', async ({ assert }) => {
    const { id } = await createCategory()

    for (const month of ['2026-13', '2026-3', '2026-03-01', '']) {
      const refused = (run: () => Promise<unknown>) =>
        assertRefused(assert, 'month', /valid month/, run)
      await refused(() => setMonthLimit(ours, id, month, 1_000))
      await refused(() => clearMonthLimit(ours, id, month))
      await refused(() => budgetOverview(ours, month))
      await refused(() => limitStatuses(ours, id, month))
      await refused(() => savingsTarget(ours, month))
    }
  })

  test('an archived category keeps its limits but gets no new ones', async ({ assert }) => {
    const { spend } = await spender()
    const food = await createCategory({ name: 'Food' })
    await setDefaultLimit(ours, food.id, 10_000, during(MONTH))
    await setMonthLimit(ours, food.id, MONTH, 9_000)
    await spend(food, 100)
    await archiveCategory(ours, food.id)

    const message = /"Food" is archived\. Restore it/
    await assertRefused(assert, 'categoryId', message, () => setDefaultLimit(ours, food.id, 1))
    await assertRefused(assert, 'categoryId', message, () => setMonthLimit(ours, food.id, MONTH, 1))

    // Taking limits away is allowed
    await clearMonthLimit(ours, food.id, MONTH)
    assert.deepEqual(await limits(food, [MONTH]), [[MONTH, 10_000, 'default']])
    await setMonthLimit(ours, food.id, MONTH, null)
    assert.deepEqual(await limits(food, [MONTH]), [[MONTH, null, 'override']])

    await restoreCategory(ours, food.id)
    await setMonthLimit(ours, food.id, MONTH, 5_000)
    assert.deepEqual(await limits(food, [MONTH, '2026-04']), [
      [MONTH, 5_000, 'override'],
      ['2026-04', 10_000, 'default'],
    ])
  })

  test('limits go with a deleted category', async ({ assert }) => {
    const food = await addCategory(ours, { name: 'Food', kind: 'expense' })
    const other = await createCategory()
    for (const { id } of [food, other]) {
      await setDefaultLimit(ours, id, 10_000)
      await setMonthLimit(ours, id, MONTH, 9_000)
    }

    await deleteCategory(ours, food.id)

    const defaults = await CategoryLimit.all()
    const overrides = await Budget.all()
    assert.deepEqual(
      [...defaults, ...overrides].map((row) => row.categoryId),
      [other.id, other.id]
    )
  })
})

test.group('Budget service, limits of one category', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('gives the category, then its parent, without those that have no limit', async ({
    assert,
  }) => {
    const { food, groceries, rent, repairs, gifts } = await household()
    const foodStatus = {
      ...{ categoryId: food.id, name: 'Food' },
      ...{ limit: 10_000, spent: 7_500, reached: false },
    }

    assert.deepEqual(await limitStatuses(ours, groceries.id, MONTH), [
      {
        ...{ categoryId: groceries.id, name: 'Groceries' },
        ...{ limit: 3_000, spent: 2_500, reached: false },
      },
      foodStatus,
    ])
    // Not its subcategories
    assert.deepEqual(await limitStatuses(ours, food.id, MONTH), [foodStatus])
    // Home has no limit
    assert.deepEqual(await limitStatuses(ours, rent.id, MONTH), [
      { categoryId: rent.id, name: 'Rent', limit: 5_000, spent: 5_000, reached: true },
    ])
    assert.deepEqual(await limitStatuses(ours, repairs.id, MONTH), [])
    assert.deepEqual(await limitStatuses(ours, gifts.id, MONTH), [])
    // Before the limits began
    assert.deepEqual(await limitStatuses(ours, groceries.id, '2026-02'), [])
  })

  test('gives only the parent when the subcategory has no limit', async ({ assert }) => {
    const { home, repairs } = await household()
    await setMonthLimit(ours, home.id, MONTH, 6_000)

    assert.deepEqual(await limitStatuses(ours, repairs.id, MONTH), [
      { categoryId: home.id, name: 'Home', limit: 6_000, spent: 6_000, reached: true },
    ])
  })

  test('has zero spent in a month without entries', async ({ assert }) => {
    const { transport } = await household()

    assert.deepEqual(await limitStatuses(ours, transport.id, '2026-04'), [
      { categoryId: transport.id, name: 'Transport', limit: 2_000, spent: 0, reached: false },
    ])
  })
})

test.group('Budget service, savings target', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('compares the net of the month with the target')
    .with([
      { target: 12_949, difference: 1, reached: true },
      { target: 12_950, difference: 0, reached: true },
      { target: 13_000, difference: -50, reached: false },
    ])
    .run(async ({ assert }, { target, difference, reached }) => {
      await household()
      await setSavingsTarget(ours, target, during(MONTH))

      const { savings } = await budgetOverview(ours, MONTH)
      assert.deepEqual(savings, { target, net: 12_950, difference, reached })
    })

  test('has no progress without a target', async ({ assert }) => {
    await household()

    const { savings } = await budgetOverview(ours, MONTH)
    assert.deepEqual(savings, { target: null, net: 12_950, difference: null, reached: false })
  })

  test('a changed or removed target leaves earlier months alone', async ({ assert }) => {
    await setSavingsTarget(ours, 5_000, during('2026-02'))
    await setSavingsTarget(ours, 6_000, during('2026-04'))
    await setSavingsTarget(ours, 7_000, during('2026-04'))
    await setSavingsTarget(ours, null, during('2026-06'))

    const targets = []
    for (const month of ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']) {
      targets.push(await savingsTarget(ours, month))
    }
    assert.deepEqual(targets, [null, 5_000, 5_000, 7_000, 7_000, null])
    assert.lengthOf(await SavingsTarget.all(), 3)
  })
})

test.group('Budget tables', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('refuse what the service would not write', async ({ assert }) => {
    const food = await createCategory()
    const salary = await createCategory({ kind: 'income' })
    const limit = (fields: Partial<CategoryLimit> = {}) =>
      CategoryLimit.create({ categoryId: food.id, fromMonth: MONTH, amount: 1, ...fields })
    const budget = (fields: Partial<Budget> = {}) =>
      Budget.create({ categoryId: food.id, month: MONTH, amount: 1, ...fields })
    const target = (fields: Partial<SavingsTarget> = {}) =>
      SavingsTarget.create({ userId: ours.id, fromMonth: MONTH, amount: 1, ...fields })
    const refused = (constraint: string, write: () => Promise<unknown>) =>
      assertConstraint(assert, constraint, write)

    await limit()
    await budget()
    await target()
    await refused('category_limits_category_id_from_month_unique', () => limit())
    await refused('budgets_category_id_month_unique', () => budget())
    await refused('savings_targets_user_id_from_month_unique', () => target())

    const income = { categoryId: salary.id }
    const kind = 'income' as any
    await refused('category_limits_category_id_kind_foreign', () => limit(income))
    await refused('budgets_category_id_kind_foreign', () => budget(income))
    await refused('category_limits_kind_check', () => limit({ ...income, kind }))
    await refused('budgets_kind_check', () => budget({ ...income, kind }))

    for (const amount of [0, -1]) {
      await refused('category_limits_amount_check', () => limit({ fromMonth: '2026-04', amount }))
      await refused('budgets_amount_check', () => budget({ month: '2026-04', amount }))
      await refused('savings_targets_amount_check', () => target({ fromMonth: '2026-04', amount }))
    }
    for (const month of ['2026-13', '2026-00', '2026-3', '0999-01']) {
      await refused('category_limits_month_check', () => limit({ fromMonth: month }))
      await refused('budgets_month_check', () => budget({ month }))
      await refused('savings_targets_month_check', () => target({ fromMonth: month }))
    }
  })
})

/**
 * These use real commits, so they run outside the global transaction. They
 * remove what they add.
 */
test.group('Budget service, transactions and concurrent writes', (group) => {
  const made: { delete(): Promise<unknown> }[] = []
  const category = async (fields: Partial<Category> = {}) => {
    const row = await createCategory(fields)
    made.unshift(row)
    return row
  }

  group.each.setup(async () => {
    const person = await createPerson()
    ours = memberFor(person)

    return async () => {
      await SavingsTarget.query().delete()
      // Limits go with their categories
      for (const row of made.splice(0)) await row.delete()
      await removePeople(person.id)
    }
  })

  test('people saving the same limit at once make one row', async ({ assert }) => {
    const food = await category()
    const amounts = [1_000, 2_000, 3_000, 4_000, 5_000]

    await Promise.all(
      amounts.flatMap((amount) => [
        setDefaultLimit(ours, food.id, amount, during(MONTH)),
        setMonthLimit(ours, food.id, MONTH, amount),
        setSavingsTarget(ours, amount, during(MONTH)),
      ])
    )

    const defaults = await CategoryLimit.query().where('categoryId', food.id)
    const overrides = await Budget.query().where('categoryId', food.id)
    const targets = await SavingsTarget.all()
    for (const rows of [defaults, overrides, targets]) {
      assert.lengthOf(rows, 1)
      assert.oneOf(rows[0].amount, amounts)
    }
  })

  test('setting a limit waits for an archive, and is then refused', async ({ assert }) => {
    const food = await category({ name: `Food ${Date.now()}` })

    // What "archiveCategory" does, held open before its commit
    const client = await db.transaction()
    try {
      await client.query().from('categories').where('id', food.id).forUpdate()
      await client.from('categories').where('id', food.id).update({ archived_at: new Date() })

      const saving = assertRefused(assert, 'categoryId', /is archived/, () =>
        setDefaultLimit(ours, food.id, 1_000)
      )
      let waiting = false
      for (let i = 0; i < 200 && !waiting; i++) {
        const { rows } = await db.rawQuery(
          `select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`
        )
        waiting = rows.length > 0
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10))
      }
      await client.commit()
      await saving

      assert.isTrue(waiting)
      assert.lengthOf(await CategoryLimit.query().where('categoryId', food.id), 0)
    } finally {
      if (!client.isCompleted) await client.rollback()
    }
  })

  test('reads and writes inside the transaction it is given', async ({ assert }) => {
    const person = await createPerson()
    const cash = await createAccount({ type: 'cash' })
    await giveAccess(cash, person, { spend: true })
    made.push(cash, { delete: () => removePeople(person.id) })
    const food = await category()
    const groceries = await category({ parentId: food.id })

    const client = await db.transaction()
    try {
      await setDefaultLimit(ours, food.id, 1_000, { client, ...during(MONTH) })
      await setMonthLimit(ours, groceries.id, MONTH, 900, { client })
      await setSavingsTarget(ours, 500, { client, ...during(MONTH) })
      await createEntry(
        {
          type: 'expense',
          amount: 950,
          date: `${MONTH}-15`,
          note: null,
          fromAccountId: cash.id,
          categoryId: groceries.id,
        },
        memberFor(person),
        { client }
      )

      const inside = await limitStatuses(ours, groceries.id, MONTH, { client })
      assert.deepEqual(
        inside.map(({ limit, spent, reached }) => [limit, spent, reached]),
        [
          [900, 950, true],
          [1_000, 950, false],
        ]
      )
      const { totals, savings } = await budgetOverview(ours, MONTH, { client })
      assert.deepInclude(totals, { limit: 1_000, spent: 950, saved: 50 })
      assert.deepInclude(savings, { target: 500, net: -950, difference: -1_450 })

      assert.deepEqual(await limitStatuses(ours, groceries.id, MONTH), [])
      assert.isNull(await savingsTarget(ours, MONTH))
    } finally {
      await client.rollback()
    }
    assert.deepEqual(await limitStatuses(ours, groceries.id, MONTH), [])
  })
})
