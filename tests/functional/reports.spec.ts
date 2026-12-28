import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { currentMonth, nextMonth, previousMonth } from '#services/dates'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { signedIn, signInAs, threePeople, twoMonths } from '#tests/helpers/reports'

type Change = { current: number; previous: number; change: number }
type Category = Change & { categoryId: number; name: string }
type Report = {
  month: string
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
  month: string
  members: ({ person: { id: number; name: string; former: boolean } } & Sums)[]
  totals: Sums
}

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
    assert.equal(data.contributions.month, month)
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

    assert.equal(data.contributions.month, before)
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
})
