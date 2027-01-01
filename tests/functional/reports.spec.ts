import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  addDays,
  currentMonth,
  monthOf,
  nextMonth,
  nextPeriod,
  previousMonth,
  previousPeriod,
  today,
} from '#utils/dates'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createEntry } from '#services/ledger/ledger_service'
import { memberFor } from '#tests/helpers/households'
import { createAccount, createCategory, createPerson, giveAccess } from '#tests/helpers/ledger'
import { queriesOf } from '#tests/helpers/queries'
import { signedIn, signInAs, threePeople, twoMonths } from '#tests/helpers/reports'

type Change = { current: number; previous: number; change: number }
type Category = Change & { categoryId: number; name: string }
type Dates = { start: string; end: string }
type Report = {
  month: string | null
  period: Dates
  previous: Dates
  next: Dates | null
  currentMonth: string
  series: { month: string; income: number; expense: number; net: number }[]
  totals: { income: Change; expense: Change; net: Change }
  comparison: Change & {
    kind: string
    categories: (Category & { direct: Change; subcategories: Category[] })[]
  }
  contributions: Contributions
}

type Sums = { household: number; personal: number; total: number; spentOnThem: number }
type Contributions = {
  members: ({ person: { id: number; name: string; former: boolean } } & Sums)[]
  totals: Sums
}

/** Of the whole page, with the session, the shared props and everything on it */
const MOST_QUERIES = 8

async function report(visit: Browser, query = '') {
  const page = await inertiaPage(visit, `/reports${query}`)

  return { ...page, data: page.props as unknown as Report }
}

const change = (current: number, previous: number) => ({
  current,
  previous,
  change: current - previous,
})

test.group('Reports', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('needs someone signed in', async ({ assert }) => {
    const response = await browser()('/reports')

    assert.equal(response.headers.get('location'), '/login')
  })

  test('needs no more queries for a household with more in it, for "{$self}"')
    .with(['', '?kind=income', `?from=${addDays(today(), -40)}&to=${today()}`])
    .run(async ({ assert }, query) => {
      const { visit, person, food } = await twoMonths()
      const count = async () => {
        let data!: Report
        const queries = await queriesOf(async () => ({ data } = await report(visit, query)))
        return { queries, data }
      }

      const before = await count()
      for (const name of ['First', 'Second', 'Third']) {
        const other = await createPerson({ fullName: name })
        const bank = await createAccount({ name, userId: other.id })
        await giveAccess(bank, person, { view: true })
        const { id: categoryId } = await createCategory({ name, parentId: food.id })
        const cost = { type: 'expense', amount: 900, note: null, categoryId } as const
        for (const date of [today(), addDays(today(), -60)]) {
          await createEntry({ ...cost, date, fromAccountId: bank.id }, memberFor(other))
        }
      }
      const after = await count()

      assert.isAbove(after.data.totals.expense.current, before.data.totals.expense.current)
      assert.equal(after.queries.length, before.queries.length)
      // Each is a trip to the database. Before raising this, see if one can go
      assert.isAtMost(after.queries.length, MOST_QUERIES, after.queries.join('\n@@'))
    })

  test('compares this month with the last, without transfers or loans', async ({ assert }) => {
    const { visit, month, before, food, groceries, rent } = await twoMonths()

    const { component, data } = await report(visit)

    assert.equal(component, 'reports/index')
    assert.equal(data.month, month)
    assert.deepEqual(data.totals, {
      income: change(8_000_000, 7_000_000),
      expense: change(1_850_000, 400_000),
      net: change(6_150_000, 6_600_000),
    })
    assert.lengthOf(data.series, 12)
    assert.deepEqual(
      data.series.slice(-2).map((row) => [row.month, row.income, row.expense]),
      [
        [before, 7_000_000, 400_000],
        [month, 8_000_000, 1_850_000],
      ]
    )

    const { comparison } = data
    assert.equal(comparison.kind, 'expense')
    assert.equal(comparison.current, 1_850_000)
    assert.deepEqual(
      comparison.categories.map((item) => [item.categoryId, item.current, item.previous]),
      [
        [rent.id, 1_500_000, 0],
        [food.id, 350_000, 400_000],
      ]
    )
    const [, foodRow] = comparison.categories
    assert.deepEqual(foodRow.direct, change(100_000, 0))
    assert.deepEqual(
      foodRow.subcategories.map((item) => [item.categoryId, item.current, item.previous]),
      [[groceries.id, 250_000, 400_000]]
    )
  })

  test('opens an earlier month from the address', async ({ assert }) => {
    const { visit, before } = await twoMonths()

    const { data } = await report(visit, `?month=${before}`)

    assert.equal(data.month, before)
    assert.equal(data.currentMonth, currentMonth())
    assert.equal(data.series.at(-1)!.month, before)
    assert.deepEqual(data.totals.expense, change(400_000, 0))
  })

  test('falls back to this month for "{$self}"')
    .with([
      'month=2026-13',
      'month=soon',
      'month=',
      'month=0001-01',
      'month=1000-05',
      `month=${nextMonth(currentMonth())}`,
      'month=2026-01&month=2026-02',
      'kind=transfer',
    ])
    .run(async ({ assert }, query) => {
      const { visit, month } = await twoMonths()

      const { data } = await report(visit, `?${query}`)

      assert.equal(data.month, month)
      assert.equal(data.comparison.kind, 'expense')
    })

  test('shows income instead when asked', async ({ assert }) => {
    const { visit, salary } = await twoMonths()

    const { data } = await report(visit, '?kind=income')

    assert.equal(data.comparison.kind, 'income')
    assert.deepEqual(
      data.comparison.categories.map((item) => [item.categoryId, item.current, item.previous]),
      [[salary.id, 8_000_000, 7_000_000]]
    )
  })

  test('matches the entries of each category in the list')
    .with(['expense', 'income'])
    .run(async ({ assert }, kind) => {
      const { visit, month } = await twoMonths()

      for (const shown of [month, previousMonth(month)]) {
        const { data } = await report(visit, `?month=${shown}&kind=${kind}`)
        const categories = data.comparison.categories.flatMap((top) => [top, ...top.subcategories])
        assert.isNotEmpty(categories)

        for (const category of categories) {
          const list = await inertiaPage(
            visit,
            `/transactions?category=${category.categoryId}&month=${shown}`
          )
          const totals = list.props.totals as { income: number; expense: number }
          assert.equal(totals[kind as 'income' | 'expense'], category.current, category.name)
        }
      }
    })

  test('shows who paid, with the same figures for everyone in the household', async ({
    assert,
  }) => {
    const { visit, ann, ben, cem, month } = await threePeople()

    const { data } = await report(visit)

    // By name: Ben, Cem, then Ledger (the name given to the signed-in person by default)
    assert.deepEqual(data.contributions.members, [
      {
        person: { id: ben.id, name: 'Ben', former: false },
        household: 30_000,
        personal: 5_000,
        total: 35_000,
        spentOnThem: 20_000,
      },
      {
        person: { id: cem.id, name: 'Cem', former: false },
        household: 0,
        personal: 0,
        total: 0,
        spentOnThem: 5_000,
      },
      {
        person: { id: ann.id, name: 'Ledger', former: false },
        household: 100_000,
        personal: 20_000,
        total: 120_000,
        spentOnThem: 0,
      },
    ])
    assert.deepEqual(data.contributions.totals, {
      household: 130_000,
      personal: 25_000,
      total: 155_000,
      spentOnThem: 25_000,
    })
    assert.equal(data.month, month)
    // The same as the spending of the page, and none of the other household's 770
    assert.equal(data.contributions.totals.total, data.totals.expense.current)

    for (const person of [ben, cem]) {
      const other = await report(await signInAs(person))
      assert.deepEqual(other.data.contributions, data.contributions)
    }
  })

  test('shows who paid in the month from the address', async ({ assert }) => {
    const { visit, ann, before } = await threePeople()

    const { data } = await report(visit, `?month=${before}`)

    assert.equal(data.month, before)
    assert.deepEqual(data.contributions.totals, {
      household: 40_000,
      personal: 0,
      total: 40_000,
      spentOnThem: 0,
    })
    assert.deepEqual(
      data.contributions.members.find((item) => item.person.id === ann.id),
      {
        person: { id: ann.id, name: 'Ledger', former: false },
        household: 40_000,
        personal: 0,
        total: 40_000,
        spentOnThem: 0,
      }
    )
    assert.equal(data.contributions.members.length, 3)
    assert.equal(data.contributions.totals.total, data.totals.expense.current)
  })

  test('has one member, and their own figures, in a household of one', async ({ assert }) => {
    const { visit, person } = await signedIn()

    const { data } = await report(visit)

    assert.lengthOf(data.contributions.members, 1)
    assert.equal(data.contributions.members[0].person.id, person.id)
    assert.deepEqual(data.contributions.totals, {
      household: 0,
      personal: 0,
      total: 0,
      spentOnThem: 0,
    })
  })

  test('opens the costs that were for a member with the same total', async ({ assert }) => {
    const { visit, ben, cem, month } = await threePeople()

    const { data } = await report(visit)

    for (const member of data.contributions.members.filter((item) => item.spentOnThem > 0)) {
      const list = await inertiaPage(visit, `/transactions?for=${member.person.id}&month=${month}`)
      const totals = list.props.totals as { expense: number }
      assert.equal(totals.expense, member.spentOnThem, member.person.name)
    }
    assert.deepEqual(
      data.contributions.members
        .filter((item) => item.spentOnThem > 0)
        .map((item) => item.person.id),
      [ben.id, cem.id]
    )
  })

  /** From the day of last month's entries to today, so that both months are in it */
  const both = (before: string) => ({ start: `${before}-15`, end: today() })
  const address = ({ start, end }: Dates) => `from=${start}&to=${end}`

  test('covers any first and last day, beside the period before', async ({ assert }) => {
    const { visit, before, cash, food, spend } = await twoMonths()
    const period = both(before)
    const earlier = previousPeriod(period)
    await spend(cash.id, food.id, 30_000, earlier.end)
    await spend(cash.id, food.id, 2_000, earlier.start)
    await spend(cash.id, food.id, 500, addDays(earlier.start, -1))

    const { data } = await report(visit, `?${address(period)}`)

    assert.isNull(data.month)
    assert.deepEqual(data.period, period)
    assert.deepEqual(data.previous, earlier)
    assert.isNull(data.next)
    assert.deepEqual(data.totals, {
      income: change(15_000_000, 0),
      expense: change(2_250_000, 32_000),
      net: change(12_750_000, -32_000),
    })
    assert.deepInclude(data.comparison, change(2_250_000, 32_000))
    assert.equal(data.contributions.totals.total, 2_250_000)
    // The chart keeps to whole months
    assert.lengthOf(data.series, 12)
    assert.equal(data.series.at(-1)!.month, currentMonth())
  })

  test('leaves out the days around a period', async ({ assert }) => {
    const { visit, before } = await twoMonths()

    for (const [start, end, spent] of [
      [`${before}-15`, `${before}-15`, 400_000],
      [`${before}-14`, `${before}-14`, 0],
      [`${before}-16`, `${before}-17`, 0],
    ] as const) {
      const { data } = await report(visit, `?${address({ start, end })}`)

      assert.equal(data.totals.expense.current, spent)
      assert.deepEqual(data.next, nextPeriod({ start, end }))
      assert.equal(data.series.at(-1)!.month, before)
    }
  })

  test('shows a period that is still going, whose chart ends this month', async ({ assert }) => {
    const { visit } = await twoMonths()
    const period = { start: today(), end: addDays(today(), 45) }

    const { data } = await report(visit, `?${address(period)}`)

    assert.deepEqual(data.period, period)
    assert.isNull(data.next)
    assert.equal(data.totals.expense.current, 1_850_000)
    assert.equal(data.series.at(-1)!.month, monthOf(today()))
  })

  test('falls back to this month for a bad period: {$self}')
    .with([
      `from=${today()}`,
      `to=${today()}`,
      `from=${today()}&to=${addDays(today(), -1)}`,
      `from=${addDays(today(), 1)}&to=${addDays(today(), 9)}`,
      'from=2026-02-30&to=2026-03-05',
      'from=2000-01-01&to=2026-01-01',
    ])
    .run(async ({ assert }, query) => {
      const { visit, month } = await twoMonths()

      const { data } = await report(visit, `?${query}`)

      assert.equal(data.month, month)
      assert.equal(data.totals.expense.current, 1_850_000)
    })

  test('matches the lists that a period links to', async ({ assert }) => {
    const { visit, before } = await twoMonths()
    const dates = address(both(before))
    type Totals = { income: number; expense: number }

    for (const kind of ['expense', 'income'] as const) {
      const { data } = await report(visit, `?${dates}&kind=${kind}`)
      const categories = data.comparison.categories.flatMap((top) => [top, ...top.subcategories])
      assert.isNotEmpty(categories)
      for (const { categoryId, current, name } of categories) {
        const list = await inertiaPage(visit, `/transactions?category=${categoryId}&${dates}`)
        assert.equal((list.props.totals as Totals)[kind], current, name)
      }
    }
  })

  test('matches the list of what was spent on a member in a period', async ({ assert }) => {
    const { visit, ben, before } = await threePeople()
    const dates = address(both(before))

    const { data } = await report(visit, `?${dates}`)

    assert.equal(data.contributions.totals.total, 195_000)
    const { spentOnThem } = data.contributions.members.find((row) => row.person.id === ben.id)!
    assert.equal(spentOnThem, 20_000)
    const list = await inertiaPage(visit, `/transactions?for=${ben.id}&${dates}`)
    assert.equal((list.props.totals as { expense: number }).expense, spentOnThem)
  })
})
