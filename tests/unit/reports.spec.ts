import type User from '#models/user'
import type Account from '#models/account'
import Category from '#models/category'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  categoryTotals,
  compareMonths,
  comparePeriods,
  compareTotals,
  contributions,
  monthSeries,
  monthTotals,
  periodContributions,
  seriesAndTotals,
} from '#services/ledger/report_service'
import { readPeriod } from '#validators/period'
import { readReportFilters } from '#validators/report'
import {
  countCash,
  createEntry,
  deleteEntry,
  updateEntry,
  type EntryInput,
} from '#services/ledger/ledger_service'
import { currentMonth, monthRange, previousPeriod, type Period } from '#utils/dates'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
  loanColumns,
  insertEntry,
} from '#tests/helpers/ledger'
import { firstMember, memberFor } from '#tests/helpers/households'
import type { Member } from '#services/members/member'

/** The first person, in the household that "createCategory" and "createPerson" use. Set before each test. */
let ours: Member

async function inOurHousehold() {
  ours = await firstMember()
}

const MONTH = '2026-03'

async function household() {
  const person = await createPerson()
  const cash = await createAccount({ type: 'cash', userId: person.id, openingBalance: 100_000 })
  // Whoever reads the reports sees all accounts, unless a test is about that
  await giveAccess(cash, ours, { view: true })

  return {
    person,
    bank: await createAccount({ openingBalance: 10_000_000 }),
    cash,
    otherCash: await createAccount({ type: 'cash' }),
    card: await createAccount(cardFields),
    food: await createCategory({ name: 'Food' }),
    salary: await createCategory({ name: 'Salary', kind: 'income' }),
  }
}

const spend = (
  from: Account,
  category: Category,
  amount: number,
  date = `${MONTH}-15`
): EntryInput => ({
  type: 'expense',
  amount,
  date,
  note: null,
  fromAccountId: from.id,
  categoryId: category.id,
})

const earn = (
  to: Account,
  category: Category,
  amount: number,
  date = `${MONTH}-15`
): EntryInput => ({
  type: 'income',
  amount,
  date,
  note: null,
  toAccountId: to.id,
  categoryId: category.id,
})

const move = (from: Account, to: Account, amount: number): EntryInput => ({
  type: 'transfer',
  amount,
  date: `${MONTH}-15`,
  note: null,
  fromAccountId: from.id,
  toAccountId: to.id,
})

const loan = async (
  side: { fromAccountId: number } | { toAccountId: number },
  person: User,
  amount: number
) =>
  insertEntry({
    type: 'loan',
    amount,
    date: `${MONTH}-15`,
    createdBy: person.id,
    ...side,
    ...(await loanColumns(person)),
  })

const archive = (category: Category) => category.merge({ archivedAt: DateTime.now() }).save()

const named = (categoryId: number, name: string, archived = false) => ({
  categoryId,
  name,
  archived,
})

const change = (current: number, previous: number) => ({
  current,
  previous,
  change: current - previous,
})

/** Name and total of each top-level category */
async function flat(month: string, kind: 'income' | 'expense' = 'expense') {
  const { categories } = await categoryTotals(ours, month, kind)

  return categories.map(({ name, total }) => [name, total])
}

const expenseOf = async (month: string, options = {}) => {
  const totals = await monthTotals(ours, month, options)

  return totals.expense
}

/** Of one period, beside a month that has nothing to do with it */
async function totalsOf(period: Period) {
  const { totals } = await seriesAndTotals(ours, { month: '2020-01', count: 1 }, [period])
  return totals[0]
}

test.group('Report service', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('rolls subcategories up into their parent', async ({ assert }) => {
    const { cash, food, person } = await household()
    const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
    const eatingOut = await createCategory({ name: 'Eating out', parentId: food.id })
    const rent = await createCategory({ name: 'Rent' })
    await createEntry(spend(cash, food, 1_000), memberFor(person))
    await createEntry(spend(cash, groceries, 2_500), memberFor(person))
    await createEntry(spend(cash, groceries, 500), memberFor(person))
    await createEntry(spend(cash, eatingOut, 4_000), memberFor(person))
    await createEntry(spend(cash, rent, 7_000), memberFor(person))

    assert.deepEqual(await categoryTotals(ours, MONTH, 'expense'), {
      month: MONTH,
      kind: 'expense',
      total: 15_000,
      categories: [
        {
          ...named(food.id, 'Food'),
          total: 8_000,
          direct: 1_000,
          subcategories: [
            { ...named(eatingOut.id, 'Eating out'), total: 4_000 },
            { ...named(groceries.id, 'Groceries'), total: 3_000 },
          ],
        },
        { ...named(rent.id, 'Rent'), total: 7_000, direct: 7_000, subcategories: [] },
      ],
    })
    assert.equal(await expenseOf(MONTH), 15_000)
  })

  test('includes a parent that only its subcategory has entries under', async ({ assert }) => {
    const { cash, food, person } = await household()
    const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
    await createEntry(spend(cash, groceries, 300), memberFor(person))

    const { categories } = await categoryTotals(ours, MONTH, 'expense')

    assert.deepEqual(categories, [
      {
        ...named(food.id, 'Food'),
        total: 300,
        direct: 0,
        subcategories: [{ ...named(groceries.id, 'Groceries'), total: 300 }],
      },
    ])
  })

  test('counts the first and last day of the month and not the days beside it', async ({
    assert,
  }) => {
    const { cash, food, salary, person } = await household()
    await createEntry(spend(cash, food, 1, '2026-02-28'), memberFor(person))
    await createEntry(spend(cash, food, 20, '2026-03-01'), memberFor(person))
    await createEntry(spend(cash, food, 300, '2026-03-31'), memberFor(person))
    await createEntry(spend(cash, food, 4_000, '2026-04-01'), memberFor(person))
    await createEntry(earn(cash, salary, 50_000, '2026-03-31'), memberFor(person))

    assert.deepEqual(await monthTotals(ours, MONTH), {
      month: MONTH,
      income: 50_000,
      expense: 320,
      net: 49_680,
    })
    assert.deepInclude(await categoryTotals(ours, MONTH, 'expense'), { total: 320 })
    const comparison = await compareMonths(ours, MONTH, 'expense')
    assert.deepInclude(comparison, { previousMonth: '2026-02', ...change(320, 1) })
  })

  test('crosses the year boundary', async ({ assert }) => {
    const { cash, food, person } = await household()
    await createEntry(spend(cash, food, 700, '2025-12-31'), memberFor(person))
    await createEntry(spend(cash, food, 900, '2026-01-01'), memberFor(person))

    assert.deepEqual(await monthSeries(ours, '2026-01', 2), [
      { month: '2025-12', income: 0, expense: 700, net: -700 },
      { month: '2026-01', income: 0, expense: 900, net: -900 },
    ])
    assert.deepInclude(await compareMonths(ours, '2026-01', 'expense'), {
      previousMonth: '2025-12',
      ...change(900, 700),
    })
  })

  test('leaves every kind of transfer out and counts a card purchase once', async ({ assert }) => {
    const { bank, cash, otherCash, card, food, person } = await household()
    const charges = await Category.findByOrFail('systemKey', 'bank_charges')
    await giveAccess(bank, person, { spend: true })
    await giveAccess(card, person, { spend: true })
    await createEntry(spend(cash, food, 2_500), memberFor(person)) // buy with cash
    await createEntry(move(bank, cash, 20_000), memberFor(person)) // ATM withdrawal
    await createEntry(move(cash, otherCash, 4_000), memberFor(person)) // give cash to family
    await createEntry(spend(card, food, 12_000), memberFor(person)) // buy with a card
    await createEntry(move(bank, card, 12_000), memberFor(person)) // pay the card bill
    await createEntry(move(card, cash, 3_000), memberFor(person)) // cash on the card
    await createEntry(spend(card, charges, 600), memberFor(person)) // fees

    assert.deepEqual(await monthTotals(ours, MONTH), {
      month: MONTH,
      income: 0,
      expense: 15_100,
      net: -15_100,
    })
    assert.deepEqual(await flat(MONTH), [
      ['Food', 14_500],
      ['Bank charges', 600],
    ])
    assert.deepEqual(await flat(MONTH, 'income'), [])
  })

  test('leaves loans out in both directions', async ({ assert }) => {
    const { cash, person } = await household()
    await loan({ fromAccountId: cash.id }, person, 5_000)
    await loan({ toAccountId: cash.id }, person, 8_000)

    assert.deepEqual(await monthTotals(ours, MONTH), {
      month: MONTH,
      income: 0,
      expense: 0,
      net: 0,
    })
    assert.deepEqual(await flat(MONTH), [])
    assert.deepEqual(await flat(MONTH, 'income'), [])
    assert.deepInclude(await compareMonths(ours, MONTH, 'expense'), change(0, 0))
  })

  test('counts what a cash count records', async ({ assert }) => {
    const { cash, person } = await household()
    const month = currentMonth()

    await countCash({ accountId: cash.id, countedAmount: 99_000 }, memberFor(person))
    await countCash({ accountId: cash.id, countedAmount: 99_400 }, memberFor(person))

    assert.deepEqual(await monthTotals(ours, month), {
      month,
      income: 400,
      expense: 1_000,
      net: -600,
    })
    assert.deepEqual(await flat(month), [['Unrecorded cash', 1_000]])
    assert.deepEqual(await flat(month, 'income'), [['Unrecorded cash', 400]])
  })

  test('keeps archived categories and flags them', async ({ assert }) => {
    const { cash, food, person } = await household()
    const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
    const old = await createCategory({ name: 'Old' })
    await createEntry(spend(cash, groceries, 200), memberFor(person))
    await createEntry(spend(cash, old, 100), memberFor(person))
    await archive(groceries)
    await archive(old)

    const totals = await categoryTotals(ours, MONTH, 'expense')

    assert.deepEqual(totals.categories, [
      {
        ...named(food.id, 'Food'),
        total: 200,
        direct: 0,
        subcategories: [{ ...named(groceries.id, 'Groceries', true), total: 200 }],
      },
      { ...named(old.id, 'Old', true), total: 100, direct: 100, subcategories: [] },
    ])
    assert.equal(totals.total, await expenseOf(MONTH))

    await archive(food)
    const { categories } = await categoryTotals(ours, MONTH, 'expense')
    assert.isTrue(categories[0].archived)
  })

  test('does not merge categories that share a name', async ({ assert }) => {
    const { cash, food, person } = await household()
    const home = await createCategory({ name: 'Home' })
    const underFood = await createCategory({ name: 'Other', parentId: food.id })
    const underHome = await createCategory({ name: 'Other', parentId: home.id })
    const gifts = await createCategory({ name: 'Gifts' })
    const giftsIncome = await createCategory({ name: 'Gifts', kind: 'income' })
    await createEntry(spend(cash, underFood, 500), memberFor(person))
    await createEntry(spend(cash, underHome, 400), memberFor(person))
    await createEntry(spend(cash, gifts, 30), memberFor(person))
    await createEntry(earn(cash, giftsIncome, 70), memberFor(person))

    const { categories } = await categoryTotals(ours, MONTH, 'expense')

    assert.deepEqual(
      categories.map((category) => [
        category.categoryId,
        category.total,
        category.subcategories.map((child) => child.categoryId),
      ]),
      [
        [food.id, 500, [underFood.id]],
        [home.id, 400, [underHome.id]],
        [gifts.id, 30, []],
      ]
    )
    const earned = await categoryTotals(ours, MONTH, 'income')
    assert.deepEqual(
      earned.categories.map((category) => [category.categoryId, category.total]),
      [[giftsIncome.id, 70]]
    )
  })

  test('orders ties by name, then id', async ({ assert }) => {
    const { cash, person } = await household()
    const b = await createCategory({ name: 'beta' })
    const a = await createCategory({ name: 'Alpha' })
    // Two active categories cannot share a name, but an archived one can
    const first = await createCategory({ name: 'Same' })
    await createEntry(spend(cash, first, 100), memberFor(person))
    await archive(first)
    const second = await createCategory({ name: 'Same' })
    for (const category of [second, b, a]) {
      await createEntry(spend(cash, category, 100), memberFor(person))
    }

    const { categories } = await categoryTotals(ours, MONTH, 'expense')

    assert.deepEqual(
      categories.map((category) => category.categoryId),
      [a.id, b.id, first.id, second.id]
    )
  })

  test('gives zeros for months without entries', async ({ assert }) => {
    const { cash, food, salary, person } = await household()
    await createEntry(earn(cash, salary, 5_000, '2026-01-10'), memberFor(person))
    await createEntry(spend(cash, food, 800, '2026-04-10'), memberFor(person))
    // Outside the series
    await createEntry(spend(cash, food, 9, '2025-12-31'), memberFor(person))

    assert.deepEqual(await monthSeries(ours, '2026-04', 4), [
      { month: '2026-01', income: 5_000, expense: 0, net: 5_000 },
      { month: '2026-02', income: 0, expense: 0, net: 0 },
      { month: '2026-03', income: 0, expense: 0, net: 0 },
      { month: '2026-04', income: 0, expense: 800, net: -800 },
    ])
    assert.deepEqual(await categoryTotals(ours, '2026-02', 'expense'), {
      month: '2026-02',
      kind: 'expense',
      total: 0,
      categories: [],
    })
    assert.deepEqual(await compareMonths(ours, '2026-03', 'expense'), {
      month: '2026-03',
      previousMonth: '2026-02',
      kind: 'expense',
      ...change(0, 0),
      categories: [],
    })
  })

  test('compares categories that have entries in one month or both', async ({ assert }) => {
    const { cash, food, person } = await household()
    const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
    const eatingOut = await createCategory({ name: 'Eating out', parentId: food.id })
    const rent = await createCategory({ name: 'Rent' })
    const travel = await createCategory({ name: 'Travel' })
    await createEntry(spend(cash, food, 100, '2026-02-10'), memberFor(person))
    await createEntry(spend(cash, groceries, 900, '2026-02-10'), memberFor(person))
    await createEntry(spend(cash, travel, 5_000, '2026-02-10'), memberFor(person))
    await createEntry(spend(cash, groceries, 600), memberFor(person))
    await createEntry(spend(cash, eatingOut, 250), memberFor(person))
    await createEntry(spend(cash, rent, 2_000), memberFor(person))

    assert.deepEqual(await compareMonths(ours, MONTH, 'expense'), {
      month: MONTH,
      previousMonth: '2026-02',
      kind: 'expense',
      ...change(2_850, 6_000),
      categories: [
        {
          ...named(rent.id, 'Rent'),
          ...change(2_000, 0),
          direct: change(2_000, 0),
          subcategories: [],
        },
        {
          ...named(food.id, 'Food'),
          ...change(850, 1_000),
          direct: change(0, 100),
          subcategories: [
            { ...named(groceries.id, 'Groceries'), ...change(600, 900) },
            { ...named(eatingOut.id, 'Eating out'), ...change(250, 0) },
          ],
        },
        {
          ...named(travel.id, 'Travel'),
          ...change(0, 5_000),
          direct: change(0, 5_000),
          subcategories: [],
        },
      ],
    })
    // Categories of the month before only are not in this month's totals
    assert.deepEqual(await flat(MONTH), [
      ['Rent', 2_000],
      ['Food', 850],
    ])
  })

  test('follows entries as they are changed, moved and deleted', async ({ assert }) => {
    const { cash, food, person } = await household()
    const rent = await createCategory({ name: 'Rent' })
    const entry = await createEntry(spend(cash, food, 1_000), memberFor(person))

    await updateEntry(entry.id, spend(cash, rent, 1_500), memberFor(person))
    assert.deepEqual(await flat(MONTH), [['Rent', 1_500]])

    await updateEntry(entry.id, spend(cash, rent, 1_500, '2026-04-02'), memberFor(person))
    assert.deepEqual(await flat(MONTH), [])
    assert.deepEqual(await flat('2026-04'), [['Rent', 1_500]])

    await deleteEntry(entry.id, memberFor(person))
    assert.deepEqual(await flat('2026-04'), [])
    assert.equal(await expenseOf('2026-04'), 0)
  })

  test('reads through the client it is given', async ({ assert }) => {
    const { cash, food, person } = await household()

    await db.transaction(async (client) => {
      await createEntry(spend(cash, food, 40), memberFor(person), { client })

      assert.equal(await expenseOf(MONTH, { client }), 40)
      assert.deepInclude(await categoryTotals(ours, MONTH, 'expense', { client }), { total: 40 })
    })
  })

  test('counts a period from its first day to its last', async ({ assert }) => {
    const { bank, cash, otherCash, food, salary, person } = await household()
    const by = memberFor(person)
    const period = { start: '2026-02-28', end: '2026-03-27' }
    const before = previousPeriod(period)
    assert.deepEqual(before, { start: '2026-01-28', end: '2026-02-27' })

    await createEntry(spend(cash, food, 1, '2026-01-27'), by)
    await createEntry(spend(cash, food, 20, '2026-01-28'), by)
    await createEntry(spend(cash, food, 300, '2026-02-27'), by)
    await createEntry(spend(cash, food, 4_000, '2026-02-28'), by)
    await createEntry(spend(cash, food, 50_000, '2026-03-27'), by)
    await createEntry(spend(cash, food, 7, '2026-03-28'), by)
    await insertEntry({ ...earn(cash, salary, 90_000, '2026-02-28'), createdBy: person.id })
    await insertEntry({ ...earn(cash, salary, 80_000, '2026-03-28'), createdBy: person.id })
    // Neither income nor spending
    await insertEntry({ ...move(cash, otherCash, 600), createdBy: person.id })
    await loan({ fromAccountId: bank.id }, person, 500)

    assert.deepEqual(await totalsOf(period), {
      income: 90_000,
      expense: 54_000,
      net: 36_000,
    })
    const spending = await comparePeriods(ours, period, before, 'expense')
    assert.deepInclude(spending, { kind: 'expense', ...change(54_000, 320) })
    assert.deepEqual(
      spending.categories.map((row) => [row.name, row.current, row.previous]),
      [['Food', 54_000, 320]]
    )
    assert.deepInclude(await comparePeriods(ours, period, before, 'income'), change(90_000, 0))
    const paid = await periodContributions(ours, period)
    assert.equal(paid.totals.total, 54_000)

    // Beside each other and months that go on around both, where each day counts once
    const { series, totals } = await seriesAndTotals(ours, { month: MONTH, count: 3 }, [
      period,
      before,
    ])
    assert.deepEqual(series, await monthSeries(ours, MONTH, 3))
    assert.deepEqual(totals, [await totalsOf(period), await totalsOf(before)])
    assert.equal(totals[1].expense, 320)
  })

  test('gives a whole month the figures of the month', async ({ assert }) => {
    const { cash, food, salary, person } = await household()
    const by = memberFor(person)
    for (const date of ['2026-02-01', '2026-02-28', '2026-03-01', '2026-03-31', '2026-04-01']) {
      await createEntry(spend(cash, food, 100, date), by)
      await insertEntry({ ...earn(cash, salary, 250, date), createdBy: person.id })
    }
    const period = monthRange(MONTH)

    const { month, ...totals } = await monthTotals(ours, MONTH)
    assert.deepEqual(await totalsOf(period), totals)
    for (const kind of ['income', 'expense'] as const) {
      const { month: of, previousMonth, ...comparison } = await compareMonths(ours, MONTH, kind)
      assert.deepEqual(await comparePeriods(ours, period, monthRange('2026-02'), kind), comparison)
      assert.deepInclude(
        comparison,
        change(kind === 'income' ? 500 : 200, kind === 'income' ? 500 : 200)
      )
    }
    const { month: paidIn, ...paid } = await contributions(ours, MONTH)
    assert.deepEqual(await periodContributions(ours, period), paid)
  })

  test('refuses a bad month or number of months', async ({ assert }) => {
    for (const month of ['2026-13', '2026-3', 'all']) {
      await assert.rejects(() => monthTotals(ours, month), RangeError)
      await assert.rejects(() => categoryTotals(ours, month, 'expense'), RangeError)
      await assert.rejects(() => compareMonths(ours, month, 'expense'), RangeError)
    }
    for (const count of [0, 1.5]) {
      await assert.rejects(() => monthSeries(ours, MONTH, count), RangeError)
    }
  })
})

test.group('Reports, choices', () => {
  test('sets the totals of two months side by side', ({ assert }) => {
    const totals = compareTotals(
      { income: 100, expense: 250, net: -150 },
      { income: 300, expense: 0, net: 300 }
    )

    assert.deepEqual(totals, {
      income: change(100, 300),
      expense: change(250, 0),
      net: change(-150, 300),
    })
  })

  test('reads {month} and {kind} from the address')
    .with([
      { query: {}, month: '2026-03', kind: 'expense' },
      { query: { month: '2025-11', kind: 'income' }, month: '2025-11', kind: 'income' },
      { query: { month: '2026-04' }, month: '2026-03', kind: 'expense' },
      { query: { month: '1001-01' }, month: '1001-01', kind: 'expense' },
      { query: { month: '1000-12' }, month: '2026-03', kind: 'expense' },
      { query: { month: ['2025-01'], kind: ['income'] }, month: '2026-03', kind: 'expense' },
    ])
    .run(({ assert }, { query, month, kind }) => {
      assert.deepEqual(readReportFilters(query, '2026-03'), { month, kind })
    })

  test('reads the dates {from} and {to} from the address')
    .with([
      { from: '2026-02-28', to: '2026-03-27', ok: true },
      { from: '2026-03-15', to: '2026-03-15', ok: true },
      // A period that is still going
      { from: '2026-03-15', to: '2026-04-14', ok: true },
      { from: '2026-03-16', to: '2026-04-15', ok: false },
      { from: '2026-03-10', to: '2026-03-09', ok: false },
      { from: '2026-02-29', to: '2026-03-09', ok: false },
      { from: '2026-02-01', to: '2026-02-30', ok: false },
      { from: '2026-02-01', to: undefined, ok: false },
      { from: undefined, to: '2026-02-01', ok: false },
      { from: ['2026-02-01'], to: '2026-02-03', ok: false },
      { from: 'soon', to: 'later', ok: false },
      { from: '1901-01-01', to: '1901-01-31', ok: true },
      { from: '1900-12-31', to: '1901-01-31', ok: false },
      { from: '2016-03-01', to: '2026-02-28', ok: true },
      { from: '2016-03-01', to: '2026-03-01', ok: false },
    ])
    .run(({ assert }, { from, to, ok }) => {
      const found = readPeriod({ from, to }, '2026-03-15')

      assert.deepEqual(found, ok ? ({ start: from, end: to } as typeof found) : null)
    })
})
