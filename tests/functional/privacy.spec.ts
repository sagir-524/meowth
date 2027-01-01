import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import { rm } from 'node:fs/promises'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import type { Rights } from '#services/access/account_access_service'
import { alertChannel } from '#shared/alert_text'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { addDays, today } from '#utils/dates'
import { deliverAlerts } from '#services/alerts/alert_delivery_service'
import { saveRepaidAlert } from '#services/loans/loan_alert_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { createEntry } from '#services/ledger/ledger_service'
import { listLoans } from '#services/loans/loan_query_service'
import { formatTaka } from '#shared/money'
import { pushesSettled } from '#services/alerts/push_delivery_service'
import { runReminders } from '#services/planning/reminder_service'
import Household from '#models/household'
import Notification from '#models/notification'
import type User from '#models/user'
import {
  baseUrl,
  browser,
  formChoices,
  inertiaPage,
  readPage,
  type Browser,
} from '#tests/helpers/browser'
import { createHousehold } from '#services/households/household_service'
import { createPerson, leave, memberFor } from '#tests/helpers/households'
import { registeredRoutes } from '#tests/helpers/isolation'
import { giveAccess } from '#tests/helpers/ledger'
import { listen } from '#tests/helpers/live'
import {
  hideNames,
  isIn,
  MARK,
  NAME,
  OLD_LOAN,
  privateHome,
  privateIn,
  SECRETS,
  takingBack,
  type PrivateHome,
} from '#tests/helpers/private_household'
import { fakePushService } from '#tests/helpers/push'
import { signedIn } from '#tests/helpers/reports'

/**
 * Someone without "See balance" on an account gets none of its private figures, in
 * nothing that the app sends. Every signed-in route needs an entry in PAGES or
 * CHANGES. The same search finds each figure for people who may see it.
 */

const date = today()

/** What to open on every page, or why it has no figures of an account */
const PAGES: Record<string, ((home: PrivateHome) => string[]) | string> = {
  'GET /dashboard': () => ['/dashboard'],
  'GET /reports': () => [
    '/reports',
    '/reports?kind=income',
    `/reports?month=${date.slice(0, 7)}`,
    `/reports?from=${addDays(date, -40)}&to=${date}`,
    `/reports?from=${addDays(date, -40)}&to=${date}&kind=income`,
  ],
  'GET /household': () => ['/household'],
  'GET /account': () => ['/account'],
  'GET /households/create': () => ['/households/create'],
  'GET /accounts': () => ['/accounts'],
  'GET /scheduled': () => ['/scheduled'],
  'GET /budgets': () => ['/budgets'],
  'GET /categories': () => ['/categories'],
  'GET /notifications': () => ['/notifications'],
  'GET /entry-form': () => ['/entry-form'],
  'GET /notifications/unread': () => ['/notifications/unread'],
  'GET /push/key': () => ['/push/key'],
  'GET /verify-email': () => ['/verify-email'],
  'GET /__transmit/events': 'It stays open. What comes over it is tested below',
  'GET /loans': () => ['/loans'],
  'GET /loans/:id': ({ loan, oldLoan }) => [`/loans/${loan.id}`, `/loans/${oldLoan.id}`],
  'GET /attachments/:id': ({ files }) => files.map((id) => `/attachments/${id}`),
  'GET /transactions': ({ accounts, owner, salary }) =>
    [
      '',
      ...Object.values(accounts).map(({ id }) => `account=${id}`),
      ...['income', 'expense', 'transfer', 'loan'].map((type) => `type=${type}`),
      `category=${salary.id}`,
      `person=${owner.id}`,
      'for=household',
      'for=personal',
      `for=${owner.id}`,
      // Not as it is written, as the page repeats what was searched
      `q=${MARK.toLowerCase()}`,
      'page=2',
      'page=99',
    ].flatMap((query) => [
      `/transactions?${query}`,
      `/transactions?month=all&${query}`,
      `/transactions?from=${addDays(date, -40)}&to=${date}&${query}`,
    ]),
}

type Change = [path: string, body: Record<string, unknown>]

const small = { amount: '1', date, note: '' }
const about = 'It is about the person or the household, and no account'

/** What to try on every route that changes something. Amounts in them are small. */
const CHANGES: Record<string, ((home: PrivateHome) => Change[]) | string> = {
  'POST /logout': about,
  // With the right one they would be gone. "deleting_login.spec.ts" has what they are told
  'POST /account/delete': () => [['', { password: 'wrong' }]],
  'POST /verify-email': about,
  'POST /verify-email/confirm': about,
  'POST /households': about,
  'POST /households/:id/open': about,
  'POST /invitations': about,
  'POST /invitations/:id/accept': about,
  'POST /invitations/:id/decline': about,
  'POST /invitations/:id/resend': about,
  'POST /invitations/:id/cancel': about,
  'POST /notifications/read': about,
  'POST /push/subscription': about,
  'DELETE /push/subscription': about,
  'POST /push/test': about,
  'POST /__transmit/subscribe': about,
  'POST /__transmit/unsubscribe': about,
  'PUT /budgets/savings': 'The target is their own',
  'DELETE /budgets/savings': 'The target is their own',
  'POST /categories': 'A category has no figures',
  'POST /categories/starter': 'A category has no figures',
  'PUT /categories/:id': 'A category has no figures',
  'POST /categories/:id/restore': 'A category has no figures',

  // Whoever tries owns the household, unless they have left it
  'POST /household/leave': () => [['', {}]],
  'POST /household/delete': () => [['', { name: 'Home' }]],
  'POST /household/members/:id/remove': ({ owner }) => [[`${owner.id}`, {}]],
  'POST /household/members/:id/pass-on': ({ owner }) => [[`${owner.id}`, {}]],

  'POST /notifications/:id/open': () => [['1', {}]],
  'POST /notifications/:id/read': () => [['1', {}]],
  'POST /categories/:id/archive': ({ salary }) => [[`${salary.id}`, {}]],
  'DELETE /categories/:id': ({ salary }) => [[`${salary.id}`, {}]],
  'PUT /budgets/categories/:id/limit': ({ food, salary }) =>
    [food, salary].map(({ id }) => [
      `${id}`,
      { scope: 'every', month: date.slice(0, 7), amount: '1' },
    ]),
  'DELETE /budgets/categories/:id/default': ({ food }) => [[`${food.id}`, {}]],
  'POST /budgets/categories/:id/months/:month/none': ({ food }) => [
    [`${food.id} ${date.slice(0, 7)}`, {}],
  ],
  'DELETE /budgets/categories/:id/months/:month': ({ food }) => [
    [`${food.id} ${date.slice(0, 7)}`, {}],
  ],

  'POST /transactions': (home) => entryForms(home).map((form) => ['', form]),
  'PUT /transactions/:id': (home) =>
    [home.expense, home.income, home.transfer, home.repayment].flatMap(({ id }) =>
      entryForms(home).map((form): Change => [`${id}`, form])
    ),
  'DELETE /transactions/:id': (home) =>
    [home.expense, home.income, home.transfer, home.repayment].map(({ id }) => [`${id}`, {}]),

  'POST /accounts': () => [
    ['', { type: 'bank', name: 'Bank', openingBalance: '1' }],
    ['', { type: 'bank', name: 'Own', openingBalance: '1' }],
  ],
  'PUT /accounts/:id': ({ accounts }) =>
    Object.values(accounts).flatMap(({ id, name }): Change[] => [
      [`${id}`, { name, openingBalance: '1' }],
      [`${id}`, { name, statementDay: '1', dueDay: '2' }],
      [`${id}`, { name: 'Wallet', amountOwed: 'x', creditLimit: 'x', openingBalance: 'x' }],
    ]),
  'DELETE /accounts/:id': eachAccount(),
  'POST /accounts/:id/archive': eachAccount(),
  'POST /accounts/:id/restore': eachAccount(),
  // They try to give themselves everything, and on their own account the owner
  'PUT /accounts/:id/access': ({ accounts, own, owner }) => [
    ...Object.values(accounts).map(({ id }): Change => [`${id}`, everything(own.userId)]),
    [`${own.id}`, everything(owner.id)],
  ],
  'POST /accounts/:id/count': eachAccount({ countedAmount: '1' }),

  'POST /scheduled': ({ accounts, food }) => [['', costForm(accounts.bank.id, food.id)]],
  'PUT /scheduled/:id': ({ cost, accounts, food }) => [
    [`${cost.id}`, costForm(accounts.cash.id, food.id)],
  ],
  'DELETE /scheduled/:id': ({ cost }) => [[`${cost.id}`, {}]],
  'POST /scheduled/:id/pay': ({ cost, accounts }) =>
    Object.values(accounts).map(({ id }) => [
      `${cost.id}`,
      { ...small, dueOn: date, fromAccountId: `${id}` },
    ]),

  'POST /loans': ({ accounts }) => [
    ['', { ...small, ...lending, accountId: `${accounts.bank.id}` }],
  ],
  'PUT /loans/:id': ({ loan, oldLoan, accounts, own }) =>
    [loan, oldLoan].flatMap(({ id }) =>
      [accounts.bank, own].map((account): Change => [
        `${id}`,
        { ...small, ...lending, accountId: `${account.id}` },
      ])
    ),
  // They try to give themselves everything, and it to everyone, and whoever added it less
  'PUT /loans/:id/sharing': ({ loan, oldLoan, own, owner }) =>
    [loan, oldLoan].flatMap(({ id }) =>
      sharingForms(own.userId, owner.id).map((form): Change => [`${id}`, form])
    ),
  'DELETE /loans/:id': ({ loan, oldLoan }) => [loan, oldLoan].map(({ id }) => [`${id}`, {}]),
  'POST /loans/:id/repayments': ({ loan, oldLoan, accounts, own }) =>
    [loan, oldLoan].flatMap(({ id }) =>
      [accounts.bank, own].flatMap((account) =>
        // One that fits, and one that does not
        ['1', '90000000'].map((amount): Change => [
          `${id}`,
          { ...small, amount, accountId: `${account.id}` },
        ])
      )
    ),
  'PUT /loans/:id/repayments/:entryId': ({ loan, repayment, own }) => [
    [`${loan.id} ${repayment.id}`, { ...small, accountId: `${own.id}` }],
    [`${loan.id} ${repayment.id}`, { ...small, amount: '90000000', accountId: `${own.id}` }],
  ],
  'DELETE /loans/:id/repayments/:entryId': ({ loan, repayment }) => [
    [`${loan.id} ${repayment.id}`, {}],
  ],
}

const everything = (userId: number) => ({
  people: [{ userId, view: true, spend: true, manage: true }],
})

const lending = { person: 'Someone', direction: 'lent' }

const sharingForms = (self: number, creator: number): Record<string, unknown>[] => [
  { everyone: false, people: [{ userId: self, shared: true, manage: true }] },
  { everyone: true, people: [] },
  { everyone: false, people: [{ userId: creator, shared: false, manage: false }] },
  // Not even what is wrong with it
  { everyone: 'x', people: 'x' },
]

const costForm = (accountId: number, categoryId: number) => ({
  ...{ name: 'Milk', amount: '1', frequency: 'monthly', nextDueOn: date },
  ...{ accountId: `${accountId}`, categoryId: `${categoryId}` },
})

function eachAccount(body: Record<string, string> = {}) {
  return ({ accounts }: PrivateHome) =>
    Object.values(accounts).map(({ id }): Change => [`${id}`, body])
}

function entryForms({ accounts, own, food, salary }: PrivateHome): Record<string, string>[] {
  const [bank, old, mine] = [accounts.bank.id, accounts.old.id, own.id].map(String)

  return [
    { ...small, type: 'expense', fromAccountId: bank, categoryId: `${food.id}` },
    { ...small, type: 'expense', fromAccountId: mine, categoryId: `${food.id}` },
    { ...small, type: 'income', toAccountId: bank, categoryId: `${salary.id}` },
    { ...small, type: 'transfer', fromAccountId: mine, toAccountId: bank },
    { ...small, type: 'transfer', fromAccountId: old, toAccountId: mine },
  ]
}

const NOTHING: Rights = { view: false, spend: false, manage: false }
const ALL: Rights = { view: true, spend: true, manage: true }

/** Everyone who does not see the balances */
const HIDDEN_FROM: { who: string; here?: Rights; elsewhere?: Rights; left?: boolean }[] = [
  { who: 'someone without a row' },
  { who: 'someone who may only add expenses', here: { ...NOTHING, spend: true } },
  { who: 'someone who may only manage', here: { ...NOTHING, manage: true } },
  { who: 'someone who may do all but see it', here: { ...ALL, view: false } },
  { who: 'someone who sees it in another household only', elsewhere: ALL },
  { who: 'someone who could do everything, and left', here: ALL, elsewhere: ALL, left: true },
]

type Setup = { here?: Rights; elsewhere?: Rights; left?: boolean }

async function setup({ here, elsewhere, left }: Setup = {}) {
  const { visit, person } = await signedIn()
  const home = await privateHome(person)
  for (const account of Object.values(home.accounts)) {
    if (here) await giveAccess(account, person, here)
    if (elsewhere) {
      await giveAccess(account, { id: person.id, householdId: home.other.id }, elsewhere)
    }
  }
  if (left) await leaveBoth(visit, person, home)

  return { visit, person, home }
}

/** They have a household of their own after that, so that every page still opens */
async function leaveBoth(visit: Browser, person: User, { owner, other }: PrivateHome) {
  const here = memberFor(person)
  // The first person in a test owns the household that everyone shares
  await Household.query().where('id', here.householdId).update({ ownerId: owner.id })
  await createHousehold({ name: 'Mine' }, person)
  await leave(here)
  await leave({ id: person.id, householdId: other.id })
  // The page it sends changes from
  await inertiaPage(visit, '/transactions')
}

/** To someone who left, what every member may see is private too */
const sharedIn = (value: unknown) =>
  ['Rice', 'Rent', 'Food', 'Salary', 'Wallet', 'Office'].filter((word) =>
    JSON.stringify(value).includes(word)
  )

/** What a response has in it: the page object of a page, or the text of anything else */
async function contentOf(response: Response): Promise<unknown> {
  const text = await response.text()
  // An error in development has the stack in it, with times and versions
  if (response.status >= 400) return readPage(text) ?? { error: text.includes(MARK) ? MARK : '' }
  if (response.headers.get('content-type')?.includes('json')) return JSON.parse(text)

  return readPage(text) ?? text
}

/** A page, and again as a partial reload of everything on it */
async function open(visit: Browser, path: string) {
  const content = await contentOf(await visit(path))
  const { component, props, version } = (content ?? {}) as {
    component?: string
    props?: object
    version?: string
  }
  if (!props) return [content]

  const partial = await visit(path, undefined, 'GET', path, {
    'x-inertia': 'true',
    'x-inertia-version': version!,
    'x-inertia-partial-component': component!,
    'x-inertia-partial-data': Object.keys(props).join(','),
  })
  return [content, await contentOf(partial)]
}

async function statusOf(visit: Browser, path: string) {
  const { status } = await visit(path)
  return status
}

const pathsOf = (home: PrivateHome) =>
  Object.values(PAGES).flatMap((paths) => (typeof paths === 'string' ? [] : paths(home)))

/** Sends a change, and gives all that comes back, up to the page it leads to */
async function send(visit: Browser, method: string, path: string, body: Record<string, unknown>) {
  return takingBack(async () => {
    const seen: unknown[] = []
    // A quick page, for messages next to a field
    // Sent as JSON, which may hold lists
    let response = await visit(path, body as Record<string, string>, method, '/household')
    for (let steps = 0; steps < 4; steps++) {
      seen.push(await contentOf(response))
      const location = response.headers.get('location')?.replace(baseUrl(), '')
      if (!location) break
      seen.push(location)
      response = await visit(location)
    }
    return seen
  })
}

function requestsOf(route: string, home: PrivateHome) {
  const [method, pattern] = route.split(' ')
  const changes = CHANGES[route]
  if (typeof changes === 'string') return []

  return changes(home).map(([ids, body]) => {
    const values = ids.split(' ')
    return { method, path: pattern.replace(/:\w+/g, () => values.shift()!), body }
  })
}

async function login({ email }: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password' })

  return visit
}

/** The secrets that are nowhere in this */
const notIn = (seen: unknown, secrets: Record<string, number>) => {
  const text = JSON.stringify(seen)
  return Object.keys(secrets).filter((name) => !isIn(text, secrets[name]))
}

test.group('Private accounts', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.timeout(60_000)
  group.teardown(() => rm(attachmentsPath(), { recursive: true, force: true }))

  test('every signed-in route is looked at here', ({ assert }) => {
    const routes = registeredRoutes().filter(({ signedIn: needsSignIn }) => needsSignIn)
    const known = [...Object.keys(PAGES), ...Object.keys(CHANGES)]

    assert.sameMembers(
      routes.map(({ route }) => route),
      known,
      'Add a new route to PAGES or CHANGES, with every way to call it'
    )
  })

  for (const { who, ...rights } of HIDDEN_FROM.filter(({ here }) => !here)) {
    test(`neither a page nor an answer names them to ${who}`, async ({ assert }) => {
      const { visit, home } = await setup(rights)
      await hideNames(home)

      for (const path of pathsOf(home)) {
        assert.notInclude(JSON.stringify(await open(visit, path)), NAME, path)
      }
      for (const route of Object.keys(CHANGES)) {
        for (const { method, path, body } of requestsOf(route, home)) {
          const seen = await send(visit, method, path, body)
          assert.notInclude(JSON.stringify(seen), NAME, `${route} ${JSON.stringify(body)}`)
        }
      }
    })
  }

  test('an entry and a planned cost say "Private account" until there is a right on it', async ({
    assert,
  }) => {
    const { visit, home, person } = await setup()
    const { bank, old, wallet } = home.accounts
    const { id: userId } = home.owner
    await createEntry(
      {
        ...{ type: 'transfer', amount: 70, date, note: null },
        ...{ fromAccountId: home.own.id, toAccountId: wallet.id },
      },
      memberFor(person)
    )
    type Named = { id: number; name: string; type?: string | null }
    const read = async () => {
      const list = await inertiaPage(visit, '/transactions?month=all')
      const planned = await inertiaPage(visit, '/scheduled')
      const entries = list.props.entries as { fromAccount: Named; toAccount: Named | null }[]
      const filters = list.props.accounts as Named[]
      const form = await formChoices(visit)
      return {
        paid: entries.find(({ fromAccount }) => fromAccount?.id === bank.id)!.fromAccount,
        moved: entries.find(({ toAccount }) => toAccount?.id === wallet.id)!.toAccount,
        planned: (planned.props.items as { account: Named }[])[0].account,
        filters: filters.map(({ name }) => name),
        choices: form.accounts.map(({ name }) => name),
      }
    }
    const hidden = { name: 'Private account', userId, owner: 'Owner', archived: false }

    const before = await read()
    assert.deepInclude(before.paid, { ...hidden, id: bank.id, type: null })
    assert.deepInclude(before.moved, { ...hidden, id: wallet.id, type: null })
    assert.deepInclude(before.planned, { ...hidden, id: bank.id })
    assert.deepEqual(before.filters, ['Own'])
    // To move money to, and the archived one is not even that
    assert.deepEqual(before.choices, ['Own', ...Array(4).fill('Private account')])

    // Any right tells its name, and nothing of the others
    await giveAccess(bank, person, { ...NOTHING, spend: true })
    await giveAccess(old, person, { ...NOTHING, manage: true })
    const after = await read()
    assert.deepInclude(after.paid, { name: 'Bank', type: 'bank' })
    assert.equal(after.moved!.name, 'Private account')
    assert.equal(after.planned.name, 'Bank')
    assert.sameMembers(after.filters, ['Bank', 'Old', 'Own'])
    assert.deepEqual(after.choices, ['Bank', 'Own', ...Array(3).fill('Private account')])

    // The owner always sees it
    const own = await inertiaPage(await login(home.owner), '/transactions?month=all')
    const names = JSON.stringify(own.props.entries)
    assert.include(names, '"Wallet"')
  })

  for (const { who, ...rights } of HIDDEN_FROM) {
    test(`no page shows anything of them to ${who}`, async ({ assert }) => {
      const { visit, home } = await setup(rights)

      for (const path of pathsOf(home)) {
        for (const content of await open(visit, path)) {
          assert.deepEqual(privateIn(content), [], path)
          if (rights.left) assert.deepEqual(sharedIn(content), [], path)
        }
      }
    })

    test(`no answer to a change tells anything of them to ${who}`, async ({ assert }) => {
      const { visit, home } = await setup(rights)

      for (const route of Object.keys(CHANGES)) {
        for (const { method, path, body } of requestsOf(route, home)) {
          const seen = await send(visit, method, path, body)
          // Their own amount comes back in "Saved ..."
          const others = privateIn(seen).filter((found) => found !== '9000000000')
          assert.deepEqual(others, [], `${method} ${path} ${JSON.stringify(body)}`)
        }
      }
    })
  }

  // Open to everyone, so not among the signed-in routes above
  test('the terms and the privacy page show nothing of them', async ({ assert }) => {
    const { visit } = await setup()

    for (const path of ['/terms', '/privacy']) {
      for (const content of await open(visit, path)) {
        assert.deepEqual(privateIn(content), [], path)
      }
    }
  })

  test('the same search finds each of them for people who may see it', async ({ assert }) => {
    const { visit, home } = await setup({ here: { ...NOTHING, view: true } })
    const seenBy = async (one: Browser) => {
      const seen: unknown[] = []
      for (const path of pathsOf(home)) seen.push(...(await open(one, path)))
      assert.include(privateIn(seen), MARK)
      return seen
    }

    const viewer = await seenBy(visit)
    assert.deepEqual(notIn(viewer, SECRETS), [])
    // Not the loan from before the app
    assert.deepEqual(notIn(viewer, { old: OLD_LOAN }), ['old'])
    const owner = await seenBy(await login(home.owner))
    assert.deepEqual(notIn(owner, { ...SECRETS, old: OLD_LOAN }), [])
  })

  test('messages have the amounts for people who may see them', async ({ assert }) => {
    const { visit, home } = await setup({ here: ALL })
    const { income, loan, repayment, own, accounts } = home
    const messages = async (method: string, path: string, body = {}) =>
      JSON.stringify(await send(visit, method, path, body))

    for (const [paisa, method, path, body] of [
      [SECRETS.income, 'DELETE', `/transactions/${income.id}`],
      [SECRETS.repayment, 'DELETE', `/loans/${loan.id}/repayments/${repayment.id}`],
      [
        SECRETS.loan - SECRETS.repayment,
        'POST',
        `/loans/${loan.id}/repayments`,
        { ...small, amount: '90000000', accountId: String(own.id) },
      ],
    ] as const) {
      assert.include(await messages(method, path, body), `৳${formatTaka(paisa)}`)
    }
    const counted = await messages('POST', `/accounts/${accounts.cash.id}/count`, {
      countedAmount: '0',
    })
    assert.include(counted, `৳${formatTaka(SECRETS.cashBalance)}`)
  })

  test('filters, search, counts and pages do not tell that something is hidden', async ({
    assert,
  }) => {
    const { visit, home } = await setup({ here: { ...ALL, view: false } })
    const list = async (query: string) => {
      const { props } = await inertiaPage(visit, `/transactions?month=all&${query}`)
      const { entries, otherEntries, pagination, totals, hasAnyEntry } = props
      const notes = (entries as { note: string }[]).map(({ note }) => note)
      return { notes, otherEntries, pagination, totals, hasAnyEntry }
    }
    const nothing = {
      ...{ notes: [], otherEntries: [], hasAnyEntry: true },
      ...{ pagination: { page: 1, lastPage: 1, total: 0 }, totals: { income: 0, expense: 0 } },
    }

    assert.deepEqual(await list('q=nothing+has+this'), nothing)
    for (const query of [
      `q=${MARK}`,
      'type=income',
      'type=transfer',
      `category=${home.salary.id}`,
      `account=${home.accounts.wallet.id}`,
      `account=${home.accounts.wallet.id}&page=7`,
      // An account of nobody here
      'account=2000000000',
    ]) {
      assert.deepEqual(await list(query), nothing, query)
    }

    // The two expenses, the newest first, are everything there is
    const both = {
      ...nothing,
      notes: ['Rice', 'Rice'],
      pagination: { page: 1, lastPage: 1, total: 2 },
      totals: { income: 0, expense: 3_400 },
    }
    for (const query of ['', `person=${home.owner.id}`, 'page=5', 'type=expense']) {
      assert.deepEqual(await list(query), both, query)
    }
    assert.deepEqual(await list(`account=${home.accounts.bank.id}`), {
      ...both,
      notes: ['Rice'],
      pagination: { page: 1, lastPage: 1, total: 1 },
      totals: { income: 0, expense: 1_100 },
    })
  })

  test('screens are told that accounts are hidden, and only then', async ({ assert }) => {
    const { visit, home, person } = await setup()
    const flags = async (one: Browser) => {
      const pages = []
      for (const path of ['/accounts', '/dashboard', '/reports']) {
        const { props } = await inertiaPage(one, path)
        pages.push(props)
      }
      return [pages[0].hiddenAccounts, pages[1].hasHiddenAccounts, pages[2].hasHiddenAccounts]
    }

    // The accounts page says nothing of those that are private
    assert.deepEqual(await flags(visit), [0, true, true])
    for (const account of Object.values(home.accounts)) {
      await giveAccess(account, person, { spend: true })
    }
    // Of the owner's five, one is archived
    assert.deepEqual(await flags(visit), [4, true, true])
    for (const account of Object.values(home.accounts)) {
      if (account.name !== 'Old') await giveAccess(account, person, { view: true })
    }
    // Income can be on the archived one
    assert.deepEqual(await flags(visit), [0, true, true])
    await giveAccess(home.accounts.old, person, { view: true })
    assert.deepEqual(await flags(visit), [0, false, false])
  })

  test('accounts are listed with any right, with nulls for what is private', async ({ assert }) => {
    const { visit, home, person } = await setup()
    const read = async () => {
      const { props } = await inertiaPage(visit, '/accounts')
      const accounts = props.accounts as { id: number; name: string }[]
      const { card } = home.accounts
      return { totals: props.totals, card: accounts.find(({ id }) => id === card.id), accounts }
    }
    const named = { type: 'card', userId: home.owner.id, owner: 'Owner', archived: false }
    const days = { statementDay: 1, dueDay: Number(date.slice(-2)) }
    const figures = {
      ...{ openingBalance: null, creditLimit: null, balance: null, card: null },
      ...{ hasEntries: null },
    }

    const unknown = await read()
    assert.deepEqual(
      unknown.accounts.map(({ name }) => name),
      ['Own']
    )
    for (const account of Object.values(home.accounts)) {
      await giveAccess(account, person, { spend: true })
    }
    const without = await read()
    assert.sameMembers(
      without.accounts.map(({ name }) => name),
      ['Bank', 'Card', 'Cash', 'Old', 'Own', 'Wallet']
    )
    assert.deepEqual(without.card, {
      ...{ id: home.accounts.card.id, name: 'Card', ...named, ...figures },
      ...{ statementDay: null, dueDay: null },
      ...{ access: { view: false, spend: true, manage: false }, given: null },
    })
    assert.deepEqual(without.totals, { money: 90_000, cardsOwed: 0 })

    // Who may change a card needs its days for that
    await giveAccess(home.accounts.card, person, { manage: true })
    const viewed = await read()
    assert.deepInclude(viewed.card, { ...figures, ...days })

    await giveAccess(home.accounts.card, person, { view: true })
    const seen = await read()
    assert.deepInclude(seen.card, { ...days, creditLimit: SECRETS.creditLimit, hasEntries: null })
    assert.deepEqual(seen.totals, { money: 90_000, cardsOwed: SECRETS.cardDebt + 2_300 })
  })

  test('a repayment is shown without a loan that is not theirs to see', async ({ assert }) => {
    const { visit, home } = await setup()
    // From before the app, and paid back to an account of the guest
    await giveAccess(home.own, home.owner, { spend: true })
    await addRepayment(
      home.oldLoan.id,
      { amount: 4_400, date, accountId: home.own.id, note: null },
      memberFor(home.owner)
    )

    const { props } = await inertiaPage(visit, '/transactions?month=all')
    const entries = props.entries as { type: string; amount: number; loan: object | null }[]
    const shown = entries.find(({ type }) => type === 'loan')
    assert.deepInclude(shown, { amount: 4_400, loan: null })
    assert.deepEqual(privateIn(props), [])
    // The owner sees whose it is
    const own = await inertiaPage(await login(home.owner), '/transactions?month=all')
    const loans = (own.props.entries as typeof entries).filter(({ type }) => type === 'loan')
    assert.isTrue(loans.every(({ loan }) => loan !== null))
  })

  /** A loan of the owner, shared with the guest, who has no right on any account */
  async function sharedHome({ manage = false } = {}) {
    const all = await setup()
    const { home, person } = all
    const owner = memberFor(home.owner)
    const share = (shared: boolean) =>
      setSharing(
        home.loan.id,
        { everyone: false, people: shared ? [{ userId: person.id, shared, manage }] : [] },
        owner
      )
    const { alert } = await share(true)
    // One more, so that they are told of a repayment too
    const repaid = await db.transaction(async (client) => {
      const input = { amount: 1, date, accountId: home.accounts.bank.id, note: `${MARK} note` }
      const entry = await addRepayment(home.loan.id, input, owner, { client })
      return saveRepaidAlert(entry, owner, client)
    })

    return { ...all, share, alerts: [alert!, repaid!] }
  }

  test('someone a loan is shared with sees that loan and nothing else', async ({ assert }) => {
    const { visit, home } = await sharedHome()
    const { loan, oldLoan, files } = home
    await hideNames(home)
    const seen: unknown[] = []
    for (const path of pathsOf(home)) seen.push(...(await open(visit, path)))

    assert.notInclude(JSON.stringify(seen), NAME)
    const { loan: amount, repayment, ...others } = SECRETS
    assert.deepEqual(notIn(seen, { amount, repayment }), [])
    assert.sameMembers(notIn(seen, { ...others, OLD_LOAN }), [...Object.keys(others), 'OLD_LOAN'])
    // Nor any figure that has one of those in it. Of the loan there are what is repaid and
    // owed, now and in the older alert, and what the large repayment could be changed to
    const known = [amount, repayment, amount - repayment, repayment + 1, amount - repayment - 1]
    known.push(amount - 1)
    assert.sameMembers([...new Set(privateIn(seen))].sort(), [MARK, ...known.map(String)].sort())

    const list = await inertiaPage(visit, '/loans')
    assert.deepEqual(
      (list.props.loans as { id: number }[]).map(({ id }) => id),
      [loan.id]
    )
    assert.deepEqual(list.props.totals, { owedToUs: amount - repayment - 1, owedByUs: 0 })
    assert.equal(await statusOf(visit, `/loans/${oldLoan.id}`), 404)
    // The file on the income is not of the loan
    const statuses = []
    for (const id of files) statuses.push(await statusOf(visit, `/attachments/${id}`))
    assert.deepEqual(statuses, [404, 200, 200])
    const accounts = await inertiaPage(visit, '/accounts')
    assert.equal(accounts.props.hiddenAccounts, 0)
  })

  test('only those who can manage a loan are told who it is shared with, or that it is', async ({
    assert,
  }) => {
    const { visit, home, person } = await sharedHome()
    const third = await createPerson({ fullName: 'Third' })
    await setSharing(
      home.loan.id,
      {
        everyone: true,
        people: [{ userId: third.id, shared: true, manage: true }],
      },
      memberFor(home.owner)
    )
    const show = async (one: Browser) => {
      const { props } = await inertiaPage(one, `/loans/${home.loan.id}`)
      return props
    }
    const everyKey = (value: unknown): string[] =>
      typeof value === 'object' && value !== null
        ? Object.entries(value).flatMap(([key, item]) => [key, ...everyKey(item)])
        : []

    const shown = await show(visit)
    assert.isNull(shown.sharing)
    assert.isNull(shown.members)
    assert.deepEqual(shown.may, { change: false, money: false, delete: false, share: false })
    const list = await inertiaPage(visit, '/loans')
    for (const value of [shown.loan, list.props.loans]) {
      const hints = everyKey(value).filter((key) => /shar|everyone|manage/i.test(key))
      assert.deepEqual(hints, [])
    }
    // The account shows them the loan too, and no more of who else sees it
    await giveAccess(home.accounts.bank, person, ALL)
    const viewed = await show(visit)
    assert.isNull(viewed.sharing)

    const managed = await show(await login(third))
    assert.deepEqual(managed.sharing, {
      everyone: true,
      people: [{ userId: third.id, manage: true }],
    })
  })

  test('a loan that is not theirs to see is like none on the sharing route', async ({ assert }) => {
    const { visit, home, person } = await setup({ here: { ...ALL, view: false } })
    const answer = async (id: number, body: Record<string, unknown>) => {
      const response = await visit(`/loans/${id}/sharing`, body as never, 'PUT', '/household')
      const { status, headers } = response
      return { status, location: headers.get('location'), content: await contentOf(response) }
    }

    for (const body of sharingForms(person.id, home.owner.id)) {
      const missing = await answer(2_000_000_000, body)
      assert.equal(missing.status, 404)
      for (const { id } of [home.loan, home.oldLoan]) {
        assert.deepEqual(await answer(id, body), missing)
      }
    }
    assert.deepEqual(await listLoans(memberFor(person)), [])
  })

  test('nothing of a loan is left anywhere once it is no longer shared', async ({
    assert,
    cleanup,
  }) => {
    const push = await fakePushService(cleanup)
    const { visit, home, person, share, alerts } = await sharedHome({ manage: true })
    const device = push.device()
    await device.saveFor(person)
    const search = async () => {
      const seen: unknown[] = []
      for (const path of pathsOf(home)) seen.push(...(await open(visit, path)))
      return privateIn(seen)
    }
    const unread = async () => {
      const { props } = await inertiaPage(visit, '/notifications')
      return props.unreadNotifications
    }
    assert.include(await search(), String(SECRETS.loan))
    assert.equal(await unread(), 2)

    await share(false)

    assert.deepEqual(await search(), [])
    assert.equal(await unread(), 0)
    assert.equal(await statusOf(visit, `/loans/${home.loan.id}`), 404)
    for (const id of home.files) {
      assert.equal(await statusOf(visit, `/attachments/${id}`), 404)
    }
    for (const { id } of alerts) {
      await visit(`/notifications/${id}/open`, {}, 'POST')
      const { flash } = await inertiaPage(visit, '/notifications')
      assert.equal(flash?.error, 'What this notification is about no longer exists')
    }
    // Nor does an answer to a change tell of it
    for (const route of Object.keys(CHANGES).filter((one) => one.includes('/loans'))) {
      for (const { method, path, body } of requestsOf(route, home)) {
        const seen = privateIn(await send(visit, method, path, body))
        assert.deepEqual(
          seen.filter((found) => found !== '9000000000'),
          [],
          `${method} ${path}`
        )
      }
    }
    // One that was on its way when that happened
    const stream = await listen(visit, 'guest', alertChannel(person.id))
    await deliverAlerts(alerts)
    await pushesSettled()
    await stream.close()
    assert.deepEqual(stream.messages, [])
    assert.deepEqual(device.messages(), [])
  })

  test('goes to the list when a change makes the loan private', async ({ assert }) => {
    const { visit, home, person } = await setup()
    await giveAccess(home.accounts.wallet, person, { spend: true })
    const { accounts, own, owner } = home
    // Made from an account of theirs, so they may change it, but not added by them
    await giveAccess(own, owner, { spend: true })
    const { loan } = await createLoan(
      {
        ...{ person: 'Someone', direction: 'lent', amount: 100, date, dueOn: null, note: null },
        ...{ accountId: own.id, predatesApp: false },
      },
      memberFor(owner)
    )
    const moved = { ...lending, amount: '1', date, note: '', accountId: String(accounts.wallet.id) }
    const response = await visit(`/loans/${loan.id}`, moved, 'PUT', '/loans')

    assert.equal(response.headers.get('location'), '/loans')
    const { flash, props } = await inertiaPage(visit, '/loans')
    assert.equal(flash?.success, 'Saved the loan')
    assert.deepEqual(props.loans, [])
  })

  test('the reminder of a card reaches only people who see its balance', async ({
    assert,
    cleanup,
  }) => {
    const push = await fakePushService(cleanup)
    const { visit, person, home } = await setup({ here: { ...ALL, view: false } })
    const theirs = await login(home.owner)
    const devices = { guest: push.device(), owner: push.device() }
    await devices.guest.saveFor(person)
    await devices.owner.saveFor(home.owner)
    const streams = {
      guest: await listen(visit, 'guest', alertChannel(person.id)),
      owner: await listen(theirs, 'owner', alertChannel(home.owner.id)),
    }
    // Nine in the morning
    await runReminders(new Date(`${date}T03:00:00Z`))
    await pushesSettled()
    for (const stream of Object.values(streams)) await stream.close()

    // Everyone is told of the rent, which is a cost of the household
    const bill = SECRETS.cardDebt + 2_300
    const sent = {
      guest: [streams.guest.messages, devices.guest.messages()],
      owner: [streams.owner.messages, devices.owner.messages()],
    }
    assert.lengthOf(devices.guest.messages(), 1)
    assert.lengthOf(devices.owner.messages(), 2)
    assert.deepEqual(privateIn(sent.guest), [])
    for (const channel of sent.owner) assertHas(assert, channel)

    const { props } = await inertiaPage(visit, '/notifications')
    assert.deepEqual(privateIn(props), [])
    assert.equal(props.unreadNotifications, 1)
    const { props: ownerProps } = await inertiaPage(theirs, '/notifications')
    assertHas(assert, ownerProps)
    assert.equal(ownerProps.unreadNotifications, 2)
    // Nor does opening the one of the owner tell that there is one
    const { id } = await Notification.findByOrFail('kind', 'card_due')
    await visit(`/notifications/${id}/open`, {}, 'POST')
    const { flash } = await inertiaPage(visit, '/notifications')
    assert.equal(flash?.error, 'What this notification is about no longer exists')

    function assertHas(on: Assert, value: unknown) {
      // The purchase is after the statement, so not in this bill
      const text = JSON.stringify(value)
      on.isTrue(isIn(text, SECRETS.cardDebt) || isIn(text, bill), text)
    }
  })
})
