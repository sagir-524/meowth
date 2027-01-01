import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import CategoryLimit from '#models/category_limit'
import { archiveCategory } from '#services/planning/category_service'
import { setDefaultLimit, setSavingsTarget } from '#services/planning/budget_service'
import SavingsTarget from '#models/savings_target'
import { currentMonth, nextMonth, previousMonth } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { MAX_AMOUNT } from '#shared/money'
import { baseUrl, browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createAccount, createCategory, createPerson } from '#tests/helpers/ledger'
import { inDefaultHousehold, memberFor } from '#tests/helpers/households'
import { queriesOf } from '#tests/helpers/queries'
import type { HouseholdRef } from '#services/members/member'

/** The household that "createCategory" and "createPerson" use. Set before each test. */
let ours: HouseholdRef

async function inOurHousehold() {
  ours = await inDefaultHousehold()
}

const MONTH = currentMonth()
const PREVIOUS = previousMonth(MONTH)
const NEXT = nextMonth(MONTH)

/** The last month the page shows: twelve months after this one */
const LAST = Array.from({ length: 12 }).reduce<string>((month) => nextMonth(month), MONTH)

type Overview = {
  month: string
  categories: {
    categoryId: number
    name: string
    archived: boolean
    limit: number | null
    source: string | null
    defaultLimit: number | null
    spent: number
    saved: number | null
    reached: boolean
    subcategories: Overview['categories']
  }[]
  totals: { limit: number; spent: number; saved: number; unlimited: number; expense: number }
  savings: { target: number | null; net: number; difference: number | null; reached: boolean }
}

/** Of the whole page, with the session, the shared props and everything on it */
const MOST_QUERIES = 8

async function signedIn() {
  const person = await createPerson()
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return { visit, person }
}

async function budgetsPage(visit: Browser, query = '') {
  const page = await inertiaPage(visit, `/budgets${query}`)

  return {
    ...page,
    overview: page.props.overview as Overview,
    usualLimits: page.props.usualLimits as Record<string, number | null>,
    hasCustom: page.props.hasCustom as boolean,
    month: page.props.month as string,
  }
}

async function errorsAfter(visit: Browser, query = '') {
  const { props } = await budgetsPage(visit, query)
  return props.errors
}

async function fieldAfter(visit: Browser, field: string) {
  const errors = await errorsAfter(visit)
  return errors[field]
}

async function overviewAfter(visit: Browser, query = '') {
  const { overview } = await budgetsPage(visit, query)
  return overview
}

async function monthAfter(visit: Browser, query: string) {
  const { month } = await budgetsPage(visit, query)
  return month
}

async function rowNamed(visit: Browser, name: string, query = '') {
  const overview = await overviewAfter(visit, query)
  return overview.categories.find((item) => item.name === name)!
}

/**
 * A small household, in paisa. This month: 60,000.00 earned from Salary, and
 * 3,200.50 spent on Groceries (under Food), 750.00 on Transport and 1,200.00 on
 * Entertainment. Food has a usual limit of 5,000.00 from this month on.
 */
async function household() {
  const { visit, person } = await signedIn()
  const bank = await createAccount({
    name: 'Bank',
    openingBalance: 100_000_000,
    userId: person.id,
  })
  const food = await createCategory({ name: 'Food' })
  const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
  const transport = await createCategory({ name: 'Transport' })
  const entertainment = await createCategory({ name: 'Entertainment' })
  const salary = await createCategory({ name: 'Salary', kind: 'income' })
  const date = `${MONTH}-01`

  await createEntry(
    {
      type: 'income',
      toAccountId: bank.id,
      categoryId: salary.id,
      amount: 6_000_000,
      date,
      note: null,
    },
    memberFor(person)
  )
  for (const [category, amount] of [
    [groceries, 320_050],
    [transport, 75_000],
    [entertainment, 120_000],
  ] as const) {
    await createEntry(
      {
        type: 'expense',
        fromAccountId: bank.id,
        categoryId: category.id,
        amount,
        date,
        note: null,
      },
      memberFor(person)
    )
  }
  await setDefaultLimit(ours, food.id, 500_000)

  return { visit, person, food, groceries, transport, entertainment, salary }
}

test.group('Budgets, signed out', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('sends {method} {path} to the login page and changes nothing')
    .with([
      { method: 'GET', path: '/budgets' },
      { method: 'PUT', path: '/budgets/categories/1/limit' },
      { method: 'PUT', path: '/budgets/savings' },
      { method: 'DELETE', path: '/budgets/savings' },
    ])
    .run(async ({ assert }, { method, path }) => {
      const visit = browser()
      await visit('/login')
      const response = await visit(path, method === 'GET' ? undefined : {}, method)

      assert.equal(response.headers.get('location'), '/login')
    })
})

test.group('Budgets', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('needs no more queries for a household with more in it, for "{$self}"')
    .with(['', `?month=${PREVIOUS}`, `?month=${NEXT}`])
    .run(async ({ assert }, query) => {
      const { visit, person, food } = await household()
      await setSavingsTarget(person, 1_000)
      const count = async () => {
        let overview!: Overview
        const queries = await queriesOf(
          async () => ({ overview } = await budgetsPage(visit, query))
        )
        return { queries, overview }
      }

      const before = await count()
      for (const name of ['First', 'Second', 'Third']) {
        const { id: userId } = await createPerson({ fullName: name })
        const { id: fromAccountId } = await createAccount({ name, userId: person.id })
        const { id } = await createCategory({ name })
        const { id: categoryId } = await createCategory({ name: `${name} part`, parentId: id })
        await createCategory({ name, parentId: food.id })
        await setDefaultLimit(ours, id, 700)
        for (const month of [MONTH, PREVIOUS]) {
          await createEntry(
            {
              ...{ type: 'expense', amount: 900, note: null, date: `${month}-01` },
              ...{ fromAccountId, categoryId, personalForId: userId },
            },
            memberFor(person)
          )
        }
      }
      const after = await count()

      assert.isAbove(after.overview.categories.length, before.overview.categories.length)
      assert.equal(after.queries.length, before.queries.length)
      // Each is a trip to the database. Before raising this, see if one can go
      assert.isAtMost(after.queries.length, MOST_QUERIES, after.queries.join('\n@@'))
    })

  test('shows totals and categories worked out by hand', async ({ assert }) => {
    const { visit, food, transport } = await household()

    const { component, overview, hasCustom } = await budgetsPage(visit)

    assert.equal(component, 'budgets/index')
    assert.isTrue(hasCustom)
    assert.equal(overview.month, MONTH)
    // The built-in categories are listed too, with nothing spent
    assert.deepEqual(
      overview.categories.map((row) => [row.name, row.limit, row.spent, row.saved]),
      [
        ['Bank charges', null, 0, null],
        ['Entertainment', null, 120_000, null],
        ['Food', 500_000, 320_050, 179_950],
        ['Transport', null, 75_000, null],
        ['Unrecorded cash', null, 0, null],
      ]
    )
    const foodRow = overview.categories.find((row) => row.name === 'Food')!
    assert.equal(foodRow.categoryId, food.id)
    assert.equal(foodRow.source, 'default')
    assert.isFalse(foodRow.reached)
    assert.deepEqual(
      foodRow.subcategories.map((row) => [row.name, row.limit, row.spent]),
      [['Groceries', null, 320_050]]
    )
    assert.equal(
      overview.categories.find((row) => row.name === 'Transport')!.categoryId,
      transport.id
    )
    assert.deepEqual(overview.totals, {
      limit: 500_000,
      spent: 320_050,
      saved: 179_950,
      unlimited: 195_000,
      expense: 515_050,
    })
  })

  test('shows the usual limits of this month for the form', async ({ assert }) => {
    const { visit, food } = await household()

    const { usualLimits } = await budgetsPage(visit, `?month=${NEXT}`)

    assert.equal(usualLimits[food.id], 500_000)

    // Also in a month from before it was set
    const past = await budgetsPage(visit, `?month=${PREVIOUS}`)
    assert.equal(past.usualLimits[food.id], 500_000)
    const shown = past.overview.categories.find((row) => row.categoryId === food.id)!
    assert.isNull(shown.defaultLimit)
  })

  test('says whether there is an active expense category of their own', async ({ assert }) => {
    const { visit } = await signedIn()
    const own = async () => {
      const { hasCustom } = await budgetsPage(visit)
      return hasCustom
    }

    await createCategory({ name: 'Salary', kind: 'income' })
    assert.isFalse(await own())
    const food = await createCategory({ name: 'Food' })
    assert.isTrue(await own())
    await archiveCategory(ours, food.id)
    assert.isFalse(await own())
  })

  test('shows a savings target against the month net', async ({ assert }) => {
    const { visit } = await household()
    await visit(`/budgets/savings`, { amount: '6,000' }, 'PUT', `/budgets`)

    const { overview } = await budgetsPage(visit)

    // Income 60,000.00 minus expense 5,150.50
    assert.deepEqual(overview.savings, {
      target: 600_000,
      net: 5_484_950,
      difference: 4_884_950,
      reached: true,
    })
  })

  test('gives the savings target a change starts from, this month whichever is viewed', async ({
    assert,
  }) => {
    const { visit, person } = await household()
    await SavingsTarget.create({ userId: person.id, fromMonth: PREVIOUS, amount: 1_000_000 })
    await setSavingsTarget(person, 2_000_000)

    const past = await budgetsPage(visit, `?month=${PREVIOUS}`)
    assert.equal(past.overview.savings.target, 1_000_000)
    assert.equal(past.props.currentTarget, 2_000_000)

    const now = await budgetsPage(visit)
    assert.equal(now.props.currentTarget, 2_000_000)
  })

  test('ignores a bad month and months more than 12 ahead', async ({ assert }) => {
    const { visit } = await household()

    assert.equal(await monthAfter(visit, '?month=2026-13'), MONTH)
    assert.equal(await monthAfter(visit, '?month=soon'), MONTH)
    assert.equal(await monthAfter(visit, `?month=${nextMonth(LAST)}`), MONTH)
    assert.equal(await monthAfter(visit, `?month=${LAST}`), LAST)
    assert.equal(await monthAfter(visit, `?month=${PREVIOUS}`), PREVIOUS)
  })

  test('sets a usual limit from this month, and keeps the month after saving', async ({
    assert,
  }) => {
    const { visit, transport } = await household()
    const response = await visit(
      `/budgets/categories/${transport.id}/limit`,
      { scope: 'every', month: NEXT, amount: '2,000' },
      'PUT',
      `/budgets?month=${NEXT}`
    )

    // The browser sends the page's address as the referer, so it comes back absolute
    assert.equal(response.headers.get('location'), `${baseUrl()}/budgets?month=${NEXT}`)
    const { props } = await budgetsPage(visit, `?month=${NEXT}`)
    assert.deepEqual(props.errors, {})
    const row = (props.overview as Overview).categories.find((item) => item.name === 'Transport')
    assert.deepEqual([row?.limit, row?.source], [200_000, 'default'])
  })

  test('sets a limit for one month only', async ({ assert }) => {
    const { visit, transport } = await household()
    await visit(
      `/budgets/categories/${transport.id}/limit`,
      { scope: 'month', month: MONTH, amount: '1,000' },
      'PUT',
      `/budgets`
    )

    const { overview } = await budgetsPage(visit)
    const row = overview.categories.find((item) => item.name === 'Transport')!
    assert.deepEqual(
      [row.limit, row.source, row.spent, row.saved],
      [100_000, 'override', 75_000, 25_000]
    )
    assert.deepEqual(overview.totals, {
      limit: 600_000,
      spent: 395_050,
      saved: 204_950,
      unlimited: 120_000,
      expense: 515_050,
    })
    const next = await budgetsPage(visit, `?month=${NEXT}`)
    assert.isNull(next.overview.categories.find((item) => item.name === 'Transport')!.limit)
  })

  test('removes the usual limit from this month on, and an earlier month keeps its own', async ({
    assert,
  }) => {
    const { visit, food } = await household()
    await CategoryLimit.create({ categoryId: food.id, fromMonth: PREVIOUS, amount: 300_000 })

    await visit(
      `/budgets/categories/${food.id}/default`,
      {},
      'DELETE',
      `/budgets?month=${PREVIOUS}`
    )

    const { overview } = await budgetsPage(visit, `?month=${PREVIOUS}`)
    assert.equal(overview.categories.find((item) => item.name === 'Food')!.limit, 300_000)
    const now = await budgetsPage(visit)
    assert.isNull(now.overview.categories.find((item) => item.name === 'Food')!.limit)
  })

  test('a usual limit change leaves past months as they were', async ({ assert }) => {
    const { visit, food } = await household()
    await CategoryLimit.create({ categoryId: food.id, fromMonth: PREVIOUS, amount: 300_000 })

    await visit(
      `/budgets/categories/${food.id}/limit`,
      { scope: 'every', month: PREVIOUS, amount: '6,000' },
      'PUT',
      `/budgets?month=${PREVIOUS}`
    )

    const past = await budgetsPage(visit, `?month=${PREVIOUS}`)
    assert.equal(past.overview.categories.find((item) => item.name === 'Food')!.limit, 300_000)
    const now = await budgetsPage(visit)
    assert.equal(now.overview.categories.find((item) => item.name === 'Food')!.limit, 600_000)
  })

  test('sets no limit in one month, then uses the usual limit again', async ({ assert }) => {
    const { visit, food } = await household()

    await visit(`/budgets/categories/${food.id}/months/${MONTH}/none`, {}, 'POST', '/budgets')
    let row = await rowNamed(visit, 'Food')
    assert.deepEqual([row.limit, row.source], [null, 'override'])

    await visit(`/budgets/categories/${food.id}/months/${MONTH}`, {}, 'DELETE', '/budgets')
    row = await rowNamed(visit, 'Food')
    assert.deepEqual([row.limit, row.source], [500_000, 'default'])
  })

  test('sets and removes the savings target', async ({ assert }) => {
    const { visit } = await household()

    await visit('/budgets/savings', { amount: '5,000' }, 'PUT', '/budgets')
    const saved = await overviewAfter(visit)
    assert.equal(saved.savings.target, 500_000)

    await visit('/budgets/savings', {}, 'DELETE', '/budgets')
    const removed = await overviewAfter(visit)
    assert.deepEqual(removed.savings, {
      target: null,
      net: 5_484_950,
      difference: null,
      reached: false,
    })
  })

  test('shows the usual limit set by another signed-in person', async ({ assert }) => {
    const { transport } = await household()
    const other = await signedIn()

    await other.visit(
      `/budgets/categories/${transport.id}/limit`,
      { scope: 'every', month: MONTH, amount: '750' },
      'PUT',
      `/budgets`
    )

    const seen = await budgetsPage(other.visit)
    const row = seen.overview.categories.find((item) => item.name === 'Transport')!
    assert.equal(row.limit, 75_000)
  })

  test('refuses a limit that is not a valid amount, on the amount field', async ({ assert }) => {
    const { visit, transport } = await household()
    const url = `/budgets/categories/${transport.id}/limit`

    for (const amount of ['-5', 'abc', String(MAX_AMOUNT / 100 + 1)]) {
      await visit(url, { scope: 'every', month: MONTH, amount }, 'PUT', '/budgets')
      assert.isString(await fieldAfter(visit, 'amount'), `"${amount}" should be refused`)
    }

    await visit(url, { scope: 'every', month: MONTH, amount: '0' }, 'PUT', '/budgets')
    assert.deepEqual(await errorsAfter(visit), { amount: 'Enter a limit greater than zero' })
  })

  test('refuses a limit with an unknown or archived category', async ({ assert }) => {
    const { visit, transport, salary } = await household()
    await archiveCategory(ours, transport.id)

    await visit(
      `/budgets/categories/${transport.id}/limit`,
      { scope: 'every', month: MONTH, amount: '100' },
      'PUT',
      '/budgets'
    )
    assert.match(String(await fieldAfter(visit, 'categoryId')), /archived/)

    await visit(
      `/budgets/categories/${salary.id}/limit`,
      { scope: 'every', month: MONTH, amount: '100' },
      'PUT',
      '/budgets'
    )
    assert.equal(await fieldAfter(visit, 'categoryId'), 'Only expense categories can have a limit')

    await visit(
      '/budgets/categories/999999/limit',
      { scope: 'every', month: MONTH, amount: '100' },
      'PUT',
      '/budgets'
    )
    assert.equal(await fieldAfter(visit, 'categoryId'), 'This category does not exist')
  })

  test('refuses a bad month for one month only', async ({ assert }) => {
    const { visit, transport } = await household()

    await visit(
      `/budgets/categories/${transport.id}/limit`,
      { scope: 'month', month: '2026-13', amount: '100' },
      'PUT',
      '/budgets'
    )

    assert.equal(await fieldAfter(visit, 'month'), 'Choose a valid month')
  })

  test('refuses a savings target that is not a valid amount', async ({ assert }) => {
    const { visit } = await household()

    await visit('/budgets/savings', { amount: '' }, 'PUT', '/budgets')
    assert.isString(await fieldAfter(visit, 'amount'))

    await visit('/budgets/savings', { amount: '0' }, 'PUT', '/budgets')
    assert.equal(await fieldAfter(visit, 'amount'), 'Enter a target greater than zero')
  })
})
