import type User from '#models/user'
import type Account from '#models/account'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  addDays,
  aroundPeriod,
  currentMonth,
  monthRange,
  nextMonth,
  previousDay,
  previousMonth,
  today,
} from '#utils/dates'
import { createEntry, type EntryInput } from '#services/ledger/ledger_service'
import { browser, formChoices, inertiaPage, type Browser } from '#tests/helpers/browser'
import {
  cardFields,
  createAccount as account,
  createCategory as category,
  createPerson,
  giveAccess,
} from '#tests/helpers/ledger'
import { memberFor } from '#tests/helpers/households'
import { queriesOf } from '#tests/helpers/queries'
import { createLoan } from '#services/loans/loan_service'

type Named = { id: number; name: string; archived: boolean }
type Entry = {
  id: number
  type: string
  amount: number
  date: string
  note: string | null
  fromAccount: Named | null
  toAccount: Named | null
  category: (Named & { parentName: string | null }) | null
  createdBy: string
}
async function signedIn() {
  const person = await createPerson()
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return { visit, person }
}

async function listPage(visit: Browser, query = '') {
  const page = await inertiaPage(visit, `/transactions${query}`)

  return {
    ...page,
    entries: page.props.entries as Entry[],
    totals: page.props.totals as { income: number; expense: number },
    pagination: page.props.pagination as { page: number; lastPage: number; total: number },
    filters: page.props.filters as Record<string, unknown>,
  }
}

/** A cash account, a bank and a category of each kind */
async function household() {
  return {
    cash: await account({ name: 'Cash', type: 'cash' }),
    bank: await account({ name: 'Bank' }),
    food: await category({ name: 'Food' }),
    salary: await category({ name: 'Salary', kind: 'income' }),
  }
}

type Household = Awaited<ReturnType<typeof household>>

/** The fields the form sends */
function form(home: Household, type: string, fields: Record<string, string> = {}) {
  const accounts: Record<string, Record<string, string>> = {
    expense: { fromAccountId: String(home.cash.id), categoryId: String(home.food.id) },
    income: { toAccountId: String(home.bank.id), categoryId: String(home.salary.id) },
    transfer: { fromAccountId: String(home.bank.id), toAccountId: String(home.cash.id) },
  }
  const details = { type, amount: '1,250.50', date: today(), note: 'Lunch' }

  return { ...details, ...accounts[type], ...fields } as Record<string, string>
}

/** Its accounts are the first person's, so anyone else is given access first */
async function spend(home: Household, person: User, fields: Partial<EntryInput> = {}) {
  await giveAccess(home.cash, person, { view: true, spend: true })
  await giveAccess(home.bank, person, { view: true, spend: true })

  return createEntry(
    {
      type: 'expense',
      amount: 500,
      date: today(),
      note: null,
      fromAccountId: home.cash.id,
      categoryId: home.food.id,
      ...fields,
    } as EntryInput,
    memberFor(person)
  )
}

const archive = (item: Account) => item.merge({ archivedAt: DateTime.now() }).save()

async function row(id: number) {
  const { type, amount, date, note, fromAccountId, toAccountId, categoryId } =
    await Transaction.findOrFail(id)

  return { type, amount, date, note, fromAccountId, toAccountId, categoryId }
}

test.group('Transactions, signed out', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('sends {method} {path} to the login page and changes nothing')
    .with([
      { method: 'GET', path: '' },
      { method: 'POST', path: '' },
      { method: 'PUT', path: '/:id' },
      { method: 'DELETE', path: '/:id' },
    ])
    .run(async ({ assert }, { method, path }) => {
      const home = await household()
      const entry = await spend(home, await createPerson())
      const visit = browser()
      await visit('/login')

      const response = await visit(
        `/transactions${path.replace(':id', String(entry.id))}`,
        method === 'GET' ? undefined : form(home, 'expense'),
        method
      )

      assert.equal(response.headers.get('location'), '/login')
      assert.lengthOf(await Transaction.all(), 1)
      const { amount } = await row(entry.id)
      assert.equal(amount, 500)
    })
})

test.group('Transactions, the number of queries', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  /**
   * Of the whole page, with the session, the shared props and everything on it. Each is a
   * trip to the database. Before raising one, see if another can go.
   */
  const MOST_QUERIES = [
    { view: 'the list', most: 12, query: () => '' },
    { view: 'a person', most: 11, query: (_: Account, { id }: User) => `?person=${id}&for=${id}` },
    { view: 'an account', most: 12, query: ({ id }: Account) => `?month=all&account=${id}` },
  ]

  test('{view} needs no more for a household with more in it')
    .with(MOST_QUERIES)
    .run(async ({ assert }, { most, query }) => {
      const { visit, person } = await signedIn()
      const home = await household()
      await spend(home, person, { personalForId: person.id })
      /** Entries of someone else, on an account and a category of their own, and a loan */
      const grow = async (name: string) => {
        const other = await createPerson({ fullName: name })
        const bank = await account({ name, userId: other.id })
        await giveAccess(bank, person, { view: true, spend: true })
        const parent = await category({ name: `${name} costs` })
        const { id: categoryId } = await category({ name, parentId: parent.id })
        const costs = { categoryId, fromAccountId: bank.id }
        await spend(home, other, { ...costs, personalForId: other.id })
        await spend(home, other, { personalForId: person.id })
        await spend(home, person, { ...costs, personalForId: person.id })
        await createLoan(
          {
            ...{ direction: 'lent', person: name, amount: 100, date: today() },
            ...{ dueOn: null, note: null, accountId: bank.id, predatesApp: false },
          },
          memberFor(other)
        )
      }
      const count = async () => {
        let page!: Awaited<ReturnType<typeof listPage>>
        const queries = await queriesOf(
          async () => (page = await listPage(visit, query(home.cash, person)))
        )
        return { queries, page }
      }

      await grow('First')
      const before = await count()
      for (const name of ['Second', 'Third', 'Fourth']) await grow(name)
      const after = await count()

      assert.isAbove(after.page.entries.length, before.page.entries.length)
      assert.equal(after.queries.length, before.queries.length)
      assert.isAtMost(after.queries.length, most, after.queries.join('\n@@'))
    })
})

test.group('Transactions, the entry form', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('offers active choices and the own cash account on any page', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const other = await createPerson()
    await account({ name: 'B cash', type: 'cash', userId: other.id })
    const own = await account({ name: 'C cash', type: 'cash', userId: person.id })
    await archive(await account({ name: 'Gone' }))
    const food = await category({ name: 'Food' })
    await category({ name: 'Rice', parentId: food.id })
    await category({ name: 'Old', archivedAt: DateTime.now() })

    const options = await formChoices(visit)

    assert.equal(options.ownCashAccountId, own.id)
    assert.deepEqual(
      options.accounts.map((item) => item.name),
      // Somebody else's is there for transfers, without its name
      ['C cash', 'Private account']
    )
    assert.notProperty(options.accounts[0], 'balance')
    assert.deepEqual(
      options.categories.map((item) => [item.name, item.parentId]).filter(([n]) => n !== null),
      [
        ['Bank charges', null],
        ['Food', null],
        ['Rice', food.id],
        ['Unrecorded cash', null],
        ['Unrecorded cash', null],
      ]
    )
    assert.equal(options.today, today())
    assert.equal(options.yesterday, previousDay(today()))
  })

  test('preselects nothing for someone without an active cash account', async ({ assert }) => {
    const { visit, person } = await signedIn()
    await archive(await account({ type: 'cash', userId: person.id }))
    const other = await createPerson()
    await account({ type: 'cash', userId: other.id })

    const options = await formChoices(visit)

    assert.isNull(options.ownCashAccountId)
  })

  test('sends no options to someone signed out, and with no page', async ({ assert }) => {
    const headers = { accept: 'application/json' }
    const answer = await browser()('/entry-form', undefined, 'GET', '/', headers)
    assert.equal(answer.status, 401)

    const { visit } = await signedIn()
    const { props } = await inertiaPage(visit, '/transactions')
    assert.notProperty(props, 'entryForm')
  })

  test('adds an {type}')
    .with([{ type: 'expense' }, { type: 'income' }, { type: 'transfer' }])
    .run(async ({ assert }, { type }) => {
      const { visit, person } = await signedIn()
      const home = await household()

      await visit('/transactions', form(home, type))

      const page = await listPage(visit)
      assert.deepEqual(page.props.errors, {})
      assert.equal(page.flash?.success, `Added ${type} of ৳1,250.50`)
      const [entry] = await Transaction.all()
      assert.equal(entry.createdBy, person.id)
      assert.deepEqual(await row(entry.id), {
        type: type as 'expense',
        amount: 125_050,
        date: today(),
        note: 'Lunch',
        fromAccountId: { expense: home.cash.id, income: null, transfer: home.bank.id }[type]!,
        toAccountId: { expense: null, income: home.bank.id, transfer: home.cash.id }[type]!,
        categoryId: { expense: home.food.id, income: home.salary.id, transfer: null }[type]!,
      })
    })

  test('goes back to the page it was sent from, with its filters', async ({ assert }) => {
    const { visit } = await signedIn()
    const home = await household()
    const from = `/transactions?month=all&type=expense&q=50%25+off+%26+more&page=2`

    const added = await visit('/transactions', form(home, 'expense'), 'POST', from)
    const refused = await visit(
      '/transactions',
      form(home, 'expense', { amount: '' }),
      'POST',
      from
    )

    for (const response of [added, refused]) {
      const location = new URL(response.headers.get('location')!, 'http://localhost')
      assert.equal(location.pathname, '/transactions')
      assert.deepEqual(Object.fromEntries(location.searchParams), {
        month: 'all',
        type: 'expense',
        q: '50% off & more',
        page: '2',
      })
    }
  })

  test('refuses {case}')
    .with([
      { case: 'no type', type: 'expense', fields: { type: '' }, field: 'type' },
      { case: 'a loan', type: 'expense', fields: { type: 'loan' }, field: 'type' },
      { case: 'no amount', type: 'expense', fields: { amount: '' }, field: 'amount' },
      { case: 'text as amount', type: 'expense', fields: { amount: 'ten' }, field: 'amount' },
      { case: 'zero', type: 'expense', fields: { amount: '0' }, field: 'amount' },
      { case: 'a negative amount', type: 'income', fields: { amount: '-5' }, field: 'amount' },
      { case: 'three decimals', type: 'expense', fields: { amount: '1.234' }, field: 'amount' },
      {
        case: 'a huge amount',
        type: 'expense',
        fields: { amount: '100000000000' },
        field: 'amount',
      },
      { case: 'no date', type: 'expense', fields: { date: '' }, field: 'date' },
      { case: 'a false date', type: 'expense', fields: { date: '2026-02-30' }, field: 'date' },
      { case: 'a future date', type: 'expense', fields: { date: '2999-01-01' }, field: 'date' },
      { case: 'a long note', type: 'expense', fields: { note: 'x'.repeat(501) }, field: 'note' },
      {
        case: 'an expense without account',
        type: 'expense',
        fields: { fromAccountId: '' },
        field: 'fromAccountId',
      },
      {
        case: 'an expense without category',
        type: 'expense',
        fields: { categoryId: '' },
        field: 'categoryId',
      },
      {
        case: 'income without account',
        type: 'income',
        fields: { toAccountId: '' },
        field: 'toAccountId',
      },
      {
        case: 'income without category',
        type: 'income',
        fields: { categoryId: '' },
        field: 'categoryId',
      },
      {
        case: 'a transfer without source',
        type: 'transfer',
        fields: { fromAccountId: '' },
        field: 'fromAccountId',
      },
      {
        case: 'a transfer without target',
        type: 'transfer',
        fields: { toAccountId: '' },
        field: 'toAccountId',
      },
      {
        case: 'an unknown account',
        type: 'expense',
        fields: { fromAccountId: '999999' },
        field: 'fromAccountId',
      },
      {
        case: 'an unknown category',
        type: 'expense',
        fields: { categoryId: '99999999999' },
        field: 'categoryId',
      },
    ])
    .run(async ({ assert }, { type, fields, field }) => {
      const { visit } = await signedIn()
      const home = await household()

      await visit('/transactions', form(home, type, fields as unknown as Record<string, string>))

      const { props } = await listPage(visit)
      assert.property(props.errors, field)
      assert.lengthOf(await Transaction.all(), 0)
    })

  test('refuses the same account twice, the other kind and archived choices', async ({
    assert,
  }) => {
    const { visit } = await signedIn()
    const home = await household()
    const old = await archive(await account({ name: 'Old' }))
    const gone = await category({ name: 'Gone', archivedAt: DateTime.now() })
    const cases = [
      ['transfer', { toAccountId: String(home.bank.id) }, 'toAccountId'],
      ['expense', { categoryId: String(home.salary.id) }, 'categoryId'],
      ['expense', { fromAccountId: String(old.id) }, 'fromAccountId'],
      ['expense', { categoryId: String(gone.id) }, 'categoryId'],
    ] as const

    for (const [type, fields, field] of cases) {
      await visit('/transactions', form(home, type, fields))
      const { props } = await listPage(visit)
      assert.property(props.errors, field)
    }
    assert.lengthOf(await Transaction.all(), 0)
  })
})

test.group('Transactions, changing and deleting', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('changes an entry, its type too, and keeps who entered it', async ({ assert }) => {
    const { visit } = await signedIn()
    const home = await household()
    const creator = await createPerson()
    const entry = await spend(home, creator)

    await visit(`/transactions/${entry.id}`, form(home, 'transfer', { note: '' }), 'PUT')

    const page = await listPage(visit)
    assert.equal(page.flash?.success, 'Saved transfer of ৳1,250.50')
    assert.deepEqual(await row(entry.id), {
      type: 'transfer',
      amount: 125_050,
      date: today(),
      note: null,
      fromAccountId: home.bank.id,
      toAccountId: home.cash.id,
      categoryId: null,
    })
    await entry.refresh()
    assert.equal(entry.createdBy, creator.id)
  })

  test('shows field errors when changing', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const home = await household()
    const entry = await spend(home, person)

    await visit(`/transactions/${entry.id}`, form(home, 'expense', { amount: '0' }), 'PUT')

    const { props } = await listPage(visit)
    assert.property(props.errors, 'amount')
    const { amount } = await row(entry.id)
    assert.equal(amount, 500)
  })

  test('deletes an entry', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const entry = await spend(await household(), person)

    await visit(`/transactions/${entry.id}`, {}, 'DELETE')

    const page = await listPage(visit)
    assert.equal(page.flash?.success, 'Deleted expense of ৳5.00')
    assert.isUndefined(page.flash?.warning)
    assert.lengthOf(await Transaction.all(), 0)
  })

  test('answers {method} for an unknown entry with 404')
    .with([
      { method: 'PUT', id: '999999' },
      { method: 'PUT', id: '99999999999' },
      { method: 'DELETE', id: '999999' },
    ])
    .run(async ({ assert }, { method, id }) => {
      const { visit } = await signedIn()

      const response = await visit(
        `/transactions/${id}`,
        form(await household(), 'expense'),
        method
      )

      assert.equal(response.status, 404)
    })

  test('keeps the archived account and category an entry already has', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const home = await household()
    const entry = await spend(home, person)
    await archive(home.cash)
    await home.food.merge({ archivedAt: DateTime.now() }).save()

    await visit(`/transactions/${entry.id}`, form(home, 'expense', { note: 'Kept' }), 'PUT')

    const page = await listPage(visit)
    assert.deepEqual(page.props.errors, {})
    const { note } = await row(entry.id)
    assert.equal(note, 'Kept')
    assert.isTrue(page.entries[0].fromAccount!.archived)
    assert.isTrue(page.entries[0].category!.archived)
  })

  test('warns when a change or deletion leaves money in an archived account', async ({
    assert,
  }) => {
    const { visit, person } = await signedIn()
    const home = await household()
    const old = await account({ name: 'Old bank', openingBalance: 50_000 })
    const card = await account({ name: 'Old card', ...cardFields })
    const first = await spend(home, person, { fromAccountId: old.id, amount: 50_000 } as never)
    const second = await createEntry(
      {
        type: 'transfer',
        amount: 700,
        date: today(),
        note: null,
        fromAccountId: home.bank.id,
        toAccountId: card.id,
      },
      memberFor(person)
    )
    await createEntry(
      {
        type: 'expense',
        amount: 700,
        date: today(),
        note: null,
        fromAccountId: card.id,
        categoryId: home.food.id,
      },
      memberFor(person)
    )
    await archive(old)
    await archive(card)

    // Moved away from the archived account: the old account is checked
    await visit(`/transactions/${first.id}`, form(home, 'expense', { amount: '500' }), 'PUT')
    const changed = await listPage(visit)
    assert.equal(
      changed.flash?.warning,
      '"Old bank" is archived but now holds ৳500.00. Restore it to include it in your totals'
    )
    assert.equal(changed.flash?.success, 'Saved expense of ৳500.00')

    await visit(`/transactions/${second.id}`, {}, 'DELETE')
    const deleted = await listPage(visit)
    assert.equal(
      deleted.flash?.warning,
      '"Old card" is archived but now owes ৳7.00. Restore it to include it in your totals'
    )
  })
})

test.group('Transactions, the list', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  /** Six entries, each with its note as its name */
  async function entries() {
    const { visit, person } = await signedIn()
    const home = await household()
    const other = await createPerson()
    const rice = await category({ name: 'Rice', parentId: home.food.id })
    const rent = await category({ name: 'Rent' })
    const lastMonth = previousDay(`${currentMonth()}-01`)

    await spend(home, person, { note: 'food', amount: 100 })
    await spend(home, other, { note: 'rice', amount: 200, categoryId: rice.id } as never)
    await spend(home, person, {
      note: '100% rent_due',
      amount: 400,
      categoryId: rent.id,
      fromAccountId: home.bank.id,
    } as never)
    await createEntry(
      {
        type: 'income',
        amount: 9000,
        date: today(),
        note: 'pay',
        toAccountId: home.bank.id,
        categoryId: home.salary.id,
      },
      memberFor(person)
    )
    await createEntry(
      {
        type: 'transfer',
        amount: 5000,
        date: today(),
        note: 'move',
        fromAccountId: home.bank.id,
        toAccountId: home.cash.id,
      },
      memberFor(person)
    )
    await spend(home, person, { note: 'old', amount: 800, date: lastMonth })

    return { visit, person, other, home, rice, rent, lastMonth }
  }

  type Seed = Awaited<ReturnType<typeof entries>>
  const notes = (list: Entry[]) => list.map((entry) => entry.note)

  test('shows this month, newest first, with names and totals', async ({ assert }) => {
    const { visit } = await entries()

    const page = await listPage(visit)

    assert.equal(page.component, 'transactions/index')
    assert.equal(page.filters.month, currentMonth())
    assert.deepEqual(notes(page.entries), ['move', 'pay', '100% rent_due', 'rice', 'food'])
    assert.equal(page.entries[3].category!.parentName, 'Food')
    assert.equal(page.entries[0].fromAccount!.name, 'Bank')
    assert.equal(page.entries[0].createdBy, 'Ledger')
    assert.deepEqual(page.totals, { income: 9000, expense: 700 })
    assert.equal(page.pagination.total, 5)
  })

  test('orders by date before the order of entry', async ({ assert }) => {
    const { visit } = await entries()

    const page = await listPage(visit, '?month=all')

    assert.equal(notes(page.entries).at(-1), 'old')
  })

  test('filters by {filter}')
    .with([
      {
        filter: 'last month',
        query: (s: Seed) => `?month=${s.lastMonth.slice(0, 7)}`,
        found: ['old'],
        totals: [0, 800],
      },
      {
        filter: 'all time',
        query: () => '?month=all',
        found: ['move', 'pay', '100% rent_due', 'rice', 'food', 'old'],
        totals: [9000, 1500],
      },
      {
        filter: 'a first and last day, which go before a month',
        query: (s: Seed) =>
          `?from=${s.lastMonth}&to=${today()}&month=all&category=${s.home.food.id}`,
        found: ['rice', 'food', 'old'],
        totals: [0, 1100],
      },
      {
        filter: 'one day',
        query: (s: Seed) => `?from=${s.lastMonth}&to=${s.lastMonth}`,
        found: ['old'],
        totals: [0, 800],
      },
      { filter: 'type', query: () => '?type=income', found: ['pay'], totals: [9000, 0] },
      { filter: 'transfers', query: () => '?type=transfer', found: ['move'], totals: [0, 0] },
      {
        filter: 'either side of an account',
        query: (s: Seed) => `?account=${s.home.cash.id}`,
        found: ['move', 'rice', 'food'],
        totals: [0, 300],
      },
      {
        filter: 'a parent category',
        query: (s: Seed) => `?category=${s.home.food.id}`,
        found: ['rice', 'food'],
        totals: [0, 300],
      },
      {
        filter: 'a subcategory',
        query: (s: Seed) => `?category=${s.rice.id}`,
        found: ['rice'],
        totals: [0, 200],
      },
      {
        filter: 'person',
        query: (s: Seed) => `?person=${s.other.id}`,
        found: ['rice'],
        totals: [0, 200],
      },
      { filter: 'note text', query: () => '?q=RI', found: ['rice'], totals: [0, 200] },
      { filter: 'a percent sign', query: () => '?q=%25', found: ['100% rent_due'] },
      { filter: 'an underscore', query: () => '?q=_', found: ['100% rent_due'] },
      { filter: 'a backslash', query: () => '?q=%5C', found: [] },
      {
        filter: 'several at once',
        query: (s: Seed) =>
          `?month=all&type=expense&account=${s.home.cash.id}&person=${s.person.id}&category=${s.home.food.id}`,
        found: ['food', 'old'],
        totals: [0, 900],
      },
    ])
    .run(async ({ assert }, { query, found, totals }) => {
      const seed = await entries()

      const page = await listPage(seed.visit, query(seed))

      assert.deepEqual(notes(page.entries), found)
      assert.equal(page.pagination.total, found.length)
      if (totals) {
        assert.deepEqual(page.totals, { income: totals[0], expense: totals[1] })
      }
    })

  test('ignores bad values in the address: {query}')
    .with([
      { query: '?month=2026-13&type=loan&page=-1' },
      { query: '?month=x&account=abc&category=1.5&person=99999999999&page=abc' },
      { query: '?month[]=1&type[a]=1&account[]=1&q[]=1&page[]=2' },
      { query: '?from=2026-02-30&to=2026-03-01' },
      { query: '?from=2026-03-02&to=2026-03-01' },
      { query: '?q=%00&account=0&page=99999999999999999999' },
    ])
    .run(async ({ assert }, { query }) => {
      const { visit } = await entries()

      const page = await listPage(visit, query)

      assert.equal(page.filters.month, currentMonth())
      assert.equal(page.pagination.page, 1)
      assert.equal(page.pagination.total, 5)
    })

  test('sends the dates that the picker steps to and starts from: {shown}')
    .with([
      { shown: 'this month', query: () => '', period: () => monthRange(currentMonth()) },
      {
        shown: 'an earlier month',
        query: () => `?month=${previousMonth(currentMonth())}`,
        period: () => monthRange(previousMonth(currentMonth())),
      },
      // Which has no dates of its own
      { shown: 'all time', query: () => '?month=all', period: () => monthRange(currentMonth()) },
      {
        shown: 'a first and last day',
        query: () => `?from=${addDays(today(), -9)}&to=${addDays(today(), -5)}`,
        period: () => ({ start: addDays(today(), -9), end: addDays(today(), -5) }),
      },
    ])
    .run(async ({ assert }, { query, period }) => {
      const { visit } = await signedIn()

      const { props } = await listPage(visit, query())

      assert.equal(props.today, today())
      assert.deepEqual(props.dates, { period: period(), ...aroundPeriod(period(), today()) })
    })

  test('keeps the other filters with a first and last day', async ({ assert }) => {
    const { visit, home, lastMonth } = await entries()
    const period = { start: lastMonth, end: today() }

    const { filters } = await listPage(
      visit,
      `?from=${period.start}&to=${period.end}&type=expense&account=${home.cash.id}&q=o`
    )

    assert.deepInclude(filters, { month: null, type: 'expense', accountId: home.cash.id })
    assert.deepInclude(filters, { period, search: 'o' })
  })

  test('shows this month for one that has not started', async ({ assert }) => {
    const { visit } = await entries()

    const page = await listPage(visit, `?month=${nextMonth(currentMonth())}`)

    assert.equal(page.filters.month, currentMonth())
    assert.equal(page.pagination.total, 5)
  })

  test('pages 30 at a time and keeps the filters', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const home = await household()
    for (let number = 1; number <= 31; number++) {
      await spend(home, person, { note: `n${number}`, amount: 10 })
    }
    await spend(home, person, { note: 'other' })

    const first = await listPage(visit, '?q=n&month=all')
    const second = await listPage(visit, '?q=n&month=all&page=2')
    const past = await listPage(visit, '?q=n&month=all&page=9')

    assert.lengthOf(first.entries, 30)
    assert.deepEqual(first.pagination, { page: 1, lastPage: 2, total: 31 })
    assert.deepEqual(notes(second.entries), ['n1'])
    assert.deepInclude(second.filters, { search: 'n', month: null, page: 2 })
    assert.deepEqual(second.totals, { income: 0, expense: 310 })
    assert.equal(past.pagination.page, 2)
    assert.equal(past.filters.page, 2)
  })

  test('tells apart no entries at all from none for the filter', async ({ assert }) => {
    const { visit, person } = await signedIn()

    const before = await listPage(visit)
    assert.isFalse(before.props.hasAnyEntry)
    await spend(await household(), person)
    const page = await listPage(visit, '?type=income')

    assert.isTrue(page.props.hasAnyEntry)
    assert.lengthOf(page.entries, 0)
  })

  test('offers archived accounts and categories as filters', async ({ assert }) => {
    const { visit } = await signedIn()
    const home = await household()
    await archive(home.bank)

    const { props } = await listPage(visit)

    const accounts = props.accounts as Named[]
    assert.deepEqual(
      accounts.map((item) => [item.name, item.archived]),
      [
        ['Bank', true],
        ['Cash', false],
      ]
    )
  })
})
