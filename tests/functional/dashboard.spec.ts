import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { currentMonth, today } from '#utils/dates'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
} from '#tests/helpers/ledger'
import { memberFor } from '#tests/helpers/households'
import { createEntry } from '#services/ledger/ledger_service'
import { createScheduledItem } from '#services/planning/scheduled_item_service'
import { signedIn, threePeople, twoMonths } from '#tests/helpers/reports'

type Dashboard = {
  accounts: { name: string; balance: number; card: { owed: number; available: number } | null }[]
  safe: { money: number; scheduled: number; cardsOwed: number; savings: number; result: number }
  coming: unknown[]
  summary: { month: string; income: number; expense: number; net: number }
  topCategories: { categoryId: number; name: string; total: number }[]
  entries: { id: number; type: string; amount: number; date: string }[]
  contributions: {
    month: string
    members: { person: { id: number; name: string }; total: number }[]
    totals: { total: number }
  }
}

/** Of the whole page, with the session, the shared props and everything on it */
const MOST_QUERIES = 26

async function dashboard(visit: Browser) {
  const page = await inertiaPage(visit, '/dashboard')

  return { ...page, data: page.props as unknown as Dashboard }
}

test.group('Dashboard', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('needs someone signed in', async ({ assert }) => {
    const response = await browser()('/dashboard')

    assert.equal(response.headers.get('location'), '/login')
  })

  test('needs no more queries for a household with more in it', async ({ assert }) => {
    const { visit, person, food } = await twoMonths()
    const count = async () => {
      const queries: string[] = []
      const add = ({ sql }: { sql: string }) => void queries.push(sql)
      const knex = db.connection().getReadClient()
      knex.on('query', add)
      const { data } = await dashboard(visit)
      knex.off('query', add)
      return { queries, data }
    }
    const grow = async (name: string) => {
      const other = await createPerson({ fullName: name })
      const card = await createAccount({ ...cardFields, name, userId: other.id })
      await giveAccess(card, person, { view: true })
      const spent = { type: 'expense' as const, amount: 900, date: today(), note: null }
      const { id: personalForId } = other
      const cost = { categoryId: food.id, personalForId }
      await createEntry({ ...spent, ...cost, fromAccountId: card.id }, memberFor(other))
      await createScheduledItem(
        {
          ...{ name, amount: 700, accountId: card.id, frequency: 'monthly' },
          ...{ ...cost, nextDueOn: today(), note: null },
        },
        memberFor(other)
      )
    }

    await grow('First')
    const before = await count()
    for (const name of ['Second', 'Third', 'Fourth', 'Fifth']) await grow(name)
    const after = await count()

    assert.isAbove(after.data.coming.length, before.data.coming.length)
    assert.equal(after.queries.length, before.queries.length)
    // Each is a trip to the database. Before raising this, see if one can go
    assert.isAtMost(after.queries.length, MOST_QUERIES, after.queries.join('\n'))
  })

  test('shows balances, the month and the biggest spending', async ({ assert }) => {
    const { visit, month, food, rent } = await twoMonths()

    const { component, data } = await dashboard(visit)

    assert.equal(component, 'dashboard')
    assert.deepInclude(data.safe, { money: 23_250_000, cardsOwed: 50_000 })
    assert.deepEqual(
      data.accounts.map((item) => [item.name, item.balance, item.card?.owed ?? null]),
      [
        ['Bank', 23_000_000, null],
        ['Card', -50_000, 50_000],
        ['Cash', 250_000, null],
      ]
    )
    assert.equal(data.accounts[1].card!.available, 4_950_000)
    assert.deepEqual(data.summary, {
      month,
      income: 8_000_000,
      expense: 1_850_000,
      net: 6_150_000,
    })
    assert.deepEqual(
      data.topCategories.map((item) => [item.categoryId, item.total]),
      [
        [rent.id, 1_500_000],
        [food.id, 350_000],
      ]
    )
  })

  test('shows the six newest entries in the order of the list', async ({ assert }) => {
    const { visit } = await twoMonths()

    const { data } = await dashboard(visit)
    const list = await inertiaPage(visit, '/transactions?month=all')
    const listed = list.props.entries as Dashboard['entries']

    assert.lengthOf(data.entries, 6)
    assert.deepEqual(
      data.entries.map((entry) => entry.id),
      listed.slice(0, 6).map((entry) => entry.id)
    )
    // The last one entered today comes first, and last month's are not reached
    assert.equal(data.entries[0].type, 'loan')
    assert.isTrue(data.entries.every((entry) => entry.date === today()))
  })

  test('leaves out archived accounts and keeps only five categories', async ({ assert }) => {
    const { visit, cash, spend } = await twoMonths()
    // As when an old entry on one is changed: the money left on it is in no total
    const archivedAt = DateTime.now()
    await createAccount({ name: 'Old', openingBalance: 700_000, archivedAt })
    await createAccount({ name: 'Old card', ...cardFields, openingBalance: -90_000, archivedAt })
    for (let number = 1; number <= 5; number++) {
      const category = await createCategory({ name: `Extra ${number}` })
      await spend(cash.id, category.id, number)
    }

    const { data } = await dashboard(visit)

    assert.deepEqual(
      data.accounts.map((item) => item.name),
      ['Bank', 'Card', 'Cash']
    )
    // 1 + 2 + 3 + 4 + 5 less than before
    assert.deepInclude(data.safe, { money: 23_249_985, cardsOwed: 50_000 })
    assert.deepEqual(
      data.topCategories.map((item) => item.name),
      ['Rent', 'Food', 'Extra 5', 'Extra 4', 'Extra 3']
    )
  })

  test('is empty before anything is added', async ({ assert }) => {
    const { visit } = await signedIn()

    const { data } = await dashboard(visit)

    assert.deepEqual(data.accounts, [])
    assert.deepEqual(data.entries, [])
    assert.deepEqual(data.topCategories, [])
    assert.deepEqual(data.summary, { month: currentMonth(), income: 0, expense: 0, net: 0 })
    assert.deepEqual(data.coming, [])
    assert.deepEqual(data.safe, { money: 0, scheduled: 0, cardsOwed: 0, savings: 0, result: 0 })
  })

  test('takes a new entry and shows the new figures', async ({ assert }) => {
    const { visit, cash, rent } = await twoMonths()
    const fields = {
      type: 'expense',
      amount: '10',
      date: today(),
      fromAccountId: String(cash.id),
      categoryId: String(rent.id),
    }

    const response = await visit('/transactions', fields, 'POST', '/dashboard')

    assert.match(response.headers.get('location')!, /\/dashboard$/)
    const { data } = await dashboard(visit)
    assert.equal(data.summary.expense, 1_851_000)
    assert.equal(data.safe.money, 23_249_000)
  })

  test('shows who paid with the same figures as the reports page', async ({ assert }) => {
    const { visit, ann, ben, cem, month } = await threePeople()

    const { data } = await dashboard(visit)
    const report = await inertiaPage(visit, '/reports')
    const reports = report.props as unknown as { contributions: Dashboard['contributions'] }

    const { month: shown, ...paid } = data.contributions
    assert.deepEqual(paid, reports.contributions as Omit<Dashboard['contributions'], 'month'>)
    assert.equal(shown, month)
    assert.deepEqual(
      data.contributions.members.map((item) => [item.person.id, item.total]),
      // In the order of the service: by name
      [
        [ben.id, 35_000],
        [cem.id, 0],
        [ann.id, 120_000],
      ]
    )
    assert.equal(data.contributions.totals.total, data.summary.expense)
  })

  test('has one member in a household of one', async ({ assert }) => {
    const { visit, person } = await signedIn()

    const { data } = await dashboard(visit)

    assert.deepEqual(
      data.contributions.members.map((item) => item.person.id),
      [person.id]
    )
  })
})
