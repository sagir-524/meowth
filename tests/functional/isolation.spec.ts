import Account from '#models/account'
import Category from '#models/category'
import Loan from '#models/loan'
import ScheduledItem from '#models/scheduled_item'
import { test } from '@japa/runner'
import { setAccess } from '#services/access/account_sharing_service'
import { alertChannel } from '#shared/alert_text'
import { limitStatuses } from '#services/planning/budget_service'
import { currentMonth, monthRange, today } from '#utils/dates'
import { createScheduledItem, updateScheduledItem } from '#services/planning/scheduled_item_service'
import { countCash, createEntry, deleteEntry, updateEntry } from '#services/ledger/ledger_service'
import type { Member } from '#services/members/member'
import { setSharing } from '#services/loans/loan_sharing_service'
import {
  addRepayment,
  deleteLoan,
  deleteRepayment,
  updateLoan,
  updateRepayment,
} from '#services/loans/loan_service'
import { costPaidBy } from '#services/ledger/scheduled_payment_service'
import { inertiaPage } from '#tests/helpers/browser'
import { MARK } from '#tests/helpers/full_household'
import {
  createSetting,
  id,
  PAID_ELSEWHERE,
  problemsOf,
  problemsOfCall,
  registeredRoutes,
  type Case,
  type ServiceCall,
  type Setting,
} from '#tests/helpers/isolation'

/**
 * No household can see or change the data of another, on any route.
 *
 * Every route of the app needs a case here, or a reason in OPEN_ROUTES. A case is
 * one complete request that works. Write every id in it as "id(...)", with a name
 * from "fillHousehold". The test then sends each of them as one of the other
 * household's, and expects what an id that does not exist gives, no text or
 * amount of that household in the answer, and none of its rows changed.
 *
 * A new table needs rows in "tests/helpers/full_household.ts".
 */

const date = today()
const month = currentMonth()

const money = { amount: '12', date, note: 'New' }
const expense = {
  type: 'expense',
  ...money,
  fromAccountId: id('bank'),
  categoryId: id('food'),
  personalForId: id('relative'),
}
const income = { type: 'income', ...money, toAccountId: id('bank'), categoryId: id('salary') }
const transfer = {
  type: 'transfer',
  ...money,
  fromAccountId: id('bank'),
  toAccountId: id('wallet'),
}
const bank = { type: 'bank', name: 'New', openingBalance: '5' }
const card = {
  type: 'card',
  name: 'New',
  amountOwed: '5',
  creditLimit: '50',
  statementDay: '2',
  dueDay: '20',
}
const cost = {
  name: 'New',
  amount: '12',
  frequency: 'monthly',
  nextDueOn: date,
  accountId: id('bank'),
  categoryId: id('food'),
  personalForId: id('relative'),
}
const payment = { dueOn: date, amount: '12', date, fromAccountId: id('bank') }
const loanBefore = { person: 'New', direction: 'lent', ...money, amount: '19' }
const loan = { ...loanBefore, accountId: id('bank') }
const repayment = { ...money, amount: '2', accountId: id('bank') }

const manager = (userId: ReturnType<typeof id>) => ({ userId, shared: true, manage: true })

const goes = 'It only leads to the page of what the notification is about'

const CASES: Record<string, Case | Case[]> = {
  // For anyone signed in, also without a household
  'GET /notifications/unread': {},
  'POST /logout': {},
  'GET /account': {},
  'POST /account/delete': {
    body: { password: 'password' },
    refused: 'They own a household with others. "own_login.spec.ts" has someone who does not',
  },
  // Whose link it is decides, and "registration.spec.ts" tries those of others. The
  // person here has confirmed their address, so all of these only send them on.
  'GET /verify-email': {},
  'POST /verify-email': { silent: 'There is nothing left to confirm' },
  'GET /verify-email/confirm': {},
  'POST /verify-email/confirm': { silent: 'There is nothing left to confirm' },
  'GET /households/create': {},
  'POST /households': { body: { name: 'New' } },
  'POST /households/:id/open': {
    path: { id: id('household') },
    forMembers: 'It is one of their own households',
  },
  // Someone they invited cannot be answered for, and nobody else's household joined
  'POST /invitations/:id/accept': { path: { id: id('received') } },
  'POST /invitations/:id/decline': { path: { id: id('received') } },
  'GET /notifications': {},
  'POST /notifications/read': {},
  'POST /notifications/:id/open': [
    { path: { id: id('limitAlert') }, silent: goes },
    { path: { id: id('costAlert') }, silent: goes },
    { path: { id: id('cardAlert') }, silent: goes },
    { path: { id: id('sharedAlert') }, silent: goes },
    { path: { id: id('repaidAlert') }, silent: goes },
    { path: { id: id('invitedAlert') }, silent: goes },
    { path: { id: id('answerAlert') }, silent: goes },
  ],
  'POST /notifications/:id/read': [
    { path: { id: id('limitAlert') } },
    { path: { id: id('invitedAlert') } },
    { path: { id: id('sharedAlert') } },
  ],
  'GET /push/key': {},
  // An endpoint is a secret of the browser that has it, so whoever sends it is
  // that browser, and takes it over from the person who used it before
  'POST /push/subscription': {
    body: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/new',
      keys: {
        p256dh:
          'BGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU',
        auth: 'AAAAAAAAAAAAAAAAAAAAAA',
      },
    },
  },
  'DELETE /push/subscription': {},
  'POST /push/test': {},
  'GET /__transmit/events': { query: { uid: 'screen' } },
  'POST /__transmit/subscribe': {
    body: { uid: 'screen', channel: id('person', alertChannel) },
    silent: 'Who listens is kept in memory',
  },
  'POST /__transmit/unsubscribe': {
    body: { uid: 'screen', channel: id('person', alertChannel) },
    silent: 'Who listens is kept in memory',
  },

  'GET /entry-form': {},
  'GET /dashboard': {},
  'GET /reports': [
    { query: { month, kind: 'expense' } },
    { query: { month, kind: 'income' } },
    { query: { from: `${month}-01`, to: monthRange(month).end, kind: 'income' } },
  ],

  'GET /household': {},
  'POST /household/delete': {
    body: { name: 'My household' },
    refused: 'Others are in it. "deleting_household.spec.ts" has someone who is alone',
  },
  'POST /household/leave': { refused: 'They own it. "leaving.spec.ts" has someone who does not' },
  'POST /household/members/:id/remove': { path: { id: id('relative') } },
  'POST /household/members/:id/pass-on': { path: { id: id('relative') } },
  'POST /invitations': { body: { email: 'new@example.com' } },
  'POST /invitations/:id/resend': { path: { id: id('invitation') } },
  'POST /invitations/:id/cancel': { path: { id: id('invitation') } },

  'GET /transactions': [
    {},
    { query: { account: id('bank'), category: id('food'), person: id('person') } },
    { query: { month: 'all', type: 'transfer', account: id('wallet') } },
    // The only filter that also lists entries of other households
    { query: { month: 'all', account: id('bank') } },
    { query: { from: `${month}-01`, to: monthRange(month).end, account: id('bank') } },
    { query: { q: 'note' } },
    { query: { month: 'all', for: id('relative') } },
  ],
  'POST /transactions': [{ body: expense }, { body: income }, { body: transfer, upload: true }],
  'PUT /transactions/:id': [
    { path: { id: id('expense') }, body: { ...expense, removeAttachmentIds: [id('expenseFile')] } },
    { path: { id: id('income') }, body: income },
    { path: { id: id('transfer') }, body: transfer, upload: true },
  ],
  'DELETE /transactions/:id': [
    { path: { id: id('expense') } },
    { path: { id: id('income') } },
    { path: { id: id('costPayment') } },
  ],
  'GET /attachments/:id': [
    { path: { id: id('expenseFile') } },
    { path: { id: id('repaymentFile') } },
  ],

  'GET /accounts': {},
  'POST /accounts': [{ body: bank }, { body: card }],
  'PUT /accounts/:id': [
    { path: { id: id('bank') }, body: bank },
    { path: { id: id('card') }, body: card },
  ],
  'DELETE /accounts/:id': { path: { id: id('spareAccount') } },
  'POST /accounts/:id/archive': { path: { id: id('spareAccount') } },
  'POST /accounts/:id/restore': { path: { id: id('oldAccount') } },
  'PUT /accounts/:id/access': {
    path: { id: id('bank') },
    body: { people: [{ userId: id('relative'), view: true, spend: true, manage: false }] },
  },
  'POST /accounts/:id/count': { path: { id: id('cash') }, body: { countedAmount: '3' } },

  'GET /scheduled': {},
  'POST /scheduled': { body: cost },
  'PUT /scheduled/:id': { path: { id: id('cost') }, body: cost },
  'DELETE /scheduled/:id': { path: { id: id('cost') } },
  'POST /scheduled/:id/pay': { path: { id: id('cost') }, body: payment },

  'GET /loans': {},
  'POST /loans': [
    { body: loan, upload: true },
    { body: { ...loanBefore, predatesApp: true } },
    {
      body: { ...loanBefore, predatesApp: true, removeAttachmentIds: [id('openingFile')] },
      refused: 'Such a loan has no entry, and so no files',
    },
  ],
  'GET /loans/:id': [
    { path: { id: id('loan') } },
    { path: { id: id('oldLoan') } },
    { path: { id: id('sharedLoan') } },
  ],
  'PUT /loans/:id': [
    { path: { id: id('loan') }, body: { ...loan, removeAttachmentIds: [id('openingFile')] } },
    { path: { id: id('oldLoan') }, body: loanBefore },
  ],
  'PUT /loans/:id/sharing': [
    {
      path: { id: id('loan') },
      body: { everyone: false, people: [manager(id('relative'))] },
    },
    { path: { id: id('oldLoan') }, body: { everyone: true, people: [manager(id('relative'))] } },
    // Added by the relative, and shared with them so that they can do this
    { path: { id: id('sharedLoan') }, body: { everyone: true, people: [manager(id('person'))] } },
  ],
  'DELETE /loans/:id': [{ path: { id: id('unpaidLoan') } }, { path: { id: id('oldLoan') } }],
  'POST /loans/:id/repayments': [
    { path: { id: id('loan') }, body: repayment },
    { path: { id: id('oldLoan') }, body: repayment, upload: true },
    { path: { id: id('sharedLoan') }, body: repayment },
  ],
  'PUT /loans/:id/repayments/:entryId': {
    path: { id: id('loan'), entryId: id('repayment') },
    body: { ...repayment, removeAttachmentIds: [id('repaymentFile')] },
  },
  'DELETE /loans/:id/repayments/:entryId': {
    path: { id: id('loan'), entryId: id('repayment') },
  },

  'GET /budgets': [{}, { query: { month } }],
  'PUT /budgets/categories/:id/limit': [
    { path: { id: id('food') }, body: { scope: 'every', month, amount: '12' } },
    { path: { id: id('groceries') }, body: { scope: 'month', month, amount: '12' } },
  ],
  'DELETE /budgets/categories/:id/default': { path: { id: id('food') } },
  'POST /budgets/categories/:id/months/:month/none': { path: { id: id('groceries'), month } },
  'DELETE /budgets/categories/:id/months/:month': { path: { id: id('groceries'), month } },
  'PUT /budgets/savings': { body: { amount: '12' } },
  'DELETE /budgets/savings': {},

  'GET /categories': {},
  'POST /categories': { body: { name: 'New', kind: 'expense', parentId: id('food') } },
  'POST /categories/starter': { refused: 'Only a household without categories of its own can' },
  'PUT /categories/:id': {
    path: { id: id('spareCategory') },
    body: { name: 'New', parentId: id('food') },
  },
  'DELETE /categories/:id': { path: { id: id('spareCategory') } },
  'POST /categories/:id/archive': [
    { path: { id: id('spareCategory') } },
    { path: { id: id('food') } },
  ],
  'POST /categories/:id/restore': { path: { id: id('oldCategory') } },
}

/** Routes that work without signing in, each with the reason why it shows no data */
const OPEN_ROUTES: Record<string, string> = {
  'GET /': 'Only redirects, to the dashboard or the sign-in page',
  'GET /login': 'The sign-in page, for guests only',
  'POST /login': 'Signs a guest in, by their password and not by an id',
  'GET /register': 'The page to register, for guests only',
  'GET /terms': 'The terms, which are the same text for everyone',
  'GET /privacy': 'The privacy page, which is the same text for everyone',
  'POST /register': 'Makes a new account that belongs to no household',
  'GET /account/deleted': 'Says that a login was deleted, to whoever has just done that',
  'GET /verify-email/link': 'Keeps what is in the link for the next page, whoever it is for',
  // A forgotten password: none of these takes an id, or reads data of a household
  'GET /forgot-password': 'Asks for an email address',
  'POST /forgot-password': 'Mails a link to the address, and tells nothing about it',
  'GET /reset-password/link': 'Keeps what is in the link for the next page',
  'GET /reset-password': 'Shows the address of the account only to whoever has its link',
  'POST /reset-password': 'Sets a password by the secret in a link, and not by an id',
  'GET /invitation/link': 'Keeps what is in the link for the next page, whoever it is for',
  'GET /invitation': 'Shows an invitation only to whoever has its link',
}

const repaid = { amount: 200, date, note: 'New' }
const newLoan = { person: 'New', direction: 'lent' as const, dueOn: null, ...repaid, amount: 1900 }

const newCost = {
  name: 'New',
  amount: 100,
  accountId: null,
  frequency: 'monthly' as const,
  nextDueOn: date,
  note: null,
}

/** An account and an expense category of one's own, for an entry */
async function ownExpenseParts({ id: userId, householdId }: Member) {
  return Promise.all([
    Account.query().where({ userId }).orderBy('id').firstOrFail(),
    Category.query().where({ householdId, kind: 'expense' }).orderBy('id').firstOrFail(),
  ])
}

/**
 * Services that check the household themselves although every route that calls
 * them has looked the id up before. No request shows whether that second check
 * is still there, so they are called directly. "ids" are those of either household.
 */
const SERVICES: Record<string, ServiceCall> = {
  'updateEntry': ({ expense: entry, bank: from, food }, member) =>
    updateEntry(
      entry,
      { type: 'expense', ...repaid, fromAccountId: from, categoryId: food },
      member
    ),
  'deleteEntry': ({ expense: entry }, member) => deleteEntry(entry, member),
  // Everything but that person is one's own
  'createEntry, for a person of theirs': async ({ relative }, member) => {
    const [account, category] = await ownExpenseParts(member)
    const input = { fromAccountId: account.id, categoryId: category.id, personalForId: relative }
    return createEntry({ type: 'expense', ...repaid, ...input }, member)
  },
  'updateEntry, for a person of theirs': async ({ relative }, member) => {
    const [account, category] = await ownExpenseParts(member)
    const input = { fromAccountId: account.id, categoryId: category.id }
    const entry = await createEntry({ type: 'expense', ...repaid, ...input }, member)
    return updateEntry(
      entry.id,
      { type: 'expense', ...repaid, ...input, personalForId: relative },
      member
    )
  },
  'createScheduledItem, for a person of theirs': async ({ relative }, member) => {
    const [, category] = await ownExpenseParts(member)
    return createScheduledItem(
      { ...newCost, categoryId: category.id, personalForId: relative },
      member
    )
  },
  'updateScheduledItem, for a person of theirs': async ({ relative }, member) => {
    const item = await ScheduledItem.query()
      .where('householdId', member.householdId)
      .orderBy('id')
      .firstOrFail()
    const input = { ...newCost, categoryId: item.categoryId, personalForId: relative }
    return updateScheduledItem(item.id, input, member)
  },
  'countCash': ({ cash }, member) => countCash({ accountId: cash, countedAmount: 300 }, member),
  'costPaidBy': ({ costPayment }, member) => costPaidBy(member, costPayment),
  'updateLoan': ({ loan: lent, bank: accountId }, member) =>
    updateLoan(lent, { ...newLoan, accountId }, member),
  'updateLoan, one without an entry': ({ oldLoan }, member) =>
    updateLoan(oldLoan, { ...newLoan, accountId: null }, member),
  'deleteLoan': ({ unpaidLoan }, member) => deleteLoan(unpaidLoan, member),
  'addRepayment': ({ loan: lent, bank: accountId }, member) =>
    addRepayment(lent, { ...repaid, accountId }, member),
  'updateRepayment': ({ repayment: entry, bank: accountId }, member) =>
    updateRepayment(entry, { ...repaid, accountId }, member),
  'deleteRepayment': ({ repayment: entry }, member) => deleteRepayment(entry, member),
  'setSharing': ({ loan: lent, relative: userId }, member) =>
    setSharing(lent, { everyone: true, people: [{ userId, shared: true, manage: true }] }, member),
  // The loan is one's own here, so only the person can be the reason
  'setSharing, for a person of theirs': async ({ relative: userId }, member) => {
    const own = await Loan.query()
      .where({ householdId: member.householdId, createdBy: member.id })
      .orderBy('id')
      .firstOrFail()
    const people = [{ userId, shared: true, manage: false }]
    return setSharing(own.id, { everyone: false, people }, member)
  },
  'setAccess': ({ bank: account, relative }, member) =>
    setAccess(account, relative, { view: true, spend: true, manage: true }, member),
  // The account is one's own here, so only the person can be the reason
  'setAccess, for a person of theirs': async ({ relative }, member) => {
    const own = await Account.query().where('userId', member.id).orderBy('id').firstOrFail()
    return setAccess(own.id, relative, { view: false, spend: true, manage: false }, member)
  },
  'limitStatuses': ({ food }, member) => limitStatuses(member, food, month),
}

const SETTINGS = [
  { title: 'Another household of strangers', inBoth: false, left: false },
  // They have recorded what is in it, so being its creator must not help either
  { title: 'Another household of the same person, not open', inBoth: true, left: false },
  // Everything of the one before, and then they left. It has to be like the first
  { title: 'A household that the person has left', inBoth: false, left: true },
]

test.group('Every route', () => {
  test('has a case here, or a reason not to', ({ assert }) => {
    const routes = registeredRoutes()
    const names = routes.map(({ route }) => route)
    const problems: string[] = []

    for (const { route, signedIn } of routes) {
      if (!CASES[route] && !OPEN_ROUTES[route]) {
        problems.push(`${route} has no case. Add one to CASES, with every id written as id("...")`)
      }
      if (OPEN_ROUTES[route] && (signedIn || CASES[route])) {
        problems.push(`${route} needs sign-in or has a case, so take it out of OPEN_ROUTES`)
      }
    }
    for (const route of [...Object.keys(CASES), ...Object.keys(OPEN_ROUTES)]) {
      if (!names.includes(route)) problems.push(`${route} is no longer a route. Take it out`)
    }

    assert.deepEqual(problems, [])
  })
})

for (const { title, inBoth, left } of SETTINGS) {
  test.group(title, (group) => {
    let setting: Setting

    // Once for the group: every attempt takes back what it did
    group.setup(async () => {
      setting = await createSetting({ inBoth, left })
      return () => setting.close()
    })
    group.each.timeout(30_000)

    test('has rows in every table, or this would not notice a leak', ({ assert }) => {
      const { tables, before, isTheirs } = setting
      const filled = new Set(before.filter(isTheirs).map(({ table }) => table))
      const problems = tables
        .filter((table) => !filled.has(table))
        .map(
          (table) => `${table} is empty. Fill it in "fillHousehold", or add it to TABLES_LEFT_OUT`
        )

      assert.deepEqual(problems, [])
    })

    test('is found by the search for leaks on the pages of its owner', async ({ assert }) => {
      const pages = ['dashboard', 'reports', 'transactions', 'accounts', 'scheduled', 'loans']
      for (const page of [...pages, 'budgets', 'categories', 'notifications', 'household']) {
        const { props } = await inertiaPage(setting.them, `/${page}`)
        const leaks = setting.leaksIn(props, new Map())
        assert.isTrue(
          leaks.some((leak) => leak.startsWith(MARK)),
          `texts on /${page}`
        )
        assert.isTrue(
          leaks.some((leak) => /^-?\d+$/.test(leak)),
          `numbers on /${page}`
        )
      }
    })

    test('is only in the balance of an account that paid there', async ({ assert }) => {
      const { visit, ids } = setting
      const { props } = await inertiaPage(visit, '/accounts')
      const accounts = props.accounts as { id: number; balance: number }[]

      // By hand from "fillHousehold": opening 6000, income 2900, borrowed 1900 and
      // repaid 900, less expense 300, transfer 800, a paid cost 100 and lent 1900
      const atHome = 8_600
      const bankBalance = accounts.find((account) => account.id === ids.own.bank)?.balance
      assert.equal(bankBalance, inBoth || left ? atHome - PAID_ELSEWHERE : atHome)
    })

    // Neither would show as a leak: a count is small, and one of two targets is
    // simply used. So both people are asked.
    test('has its own unread count and savings target', async ({ assert }) => {
      const { visit, them } = setting
      const seenBy = async (person: typeof visit) => {
        const { props } = await inertiaPage(person, '/budgets')
        return [props.unreadNotifications, props.currentTarget]
      }

      // Seven alerts each, and the targets that "fillHousehold" sets
      assert.deepEqual(await seenBy(visit), [7, 600])
      assert.deepEqual(await seenBy(them), [7, 6_000_000_037])
    })

    for (const [name, work] of Object.entries(SERVICES)) {
      test(`stays apart in the service: ${name}`, async ({ assert }) => {
        assert.deepEqual(await problemsOfCall(work, setting), [])
      })
    }

    for (const [route, cases] of Object.entries(CASES)) {
      test(`stays apart: ${route}`, async ({ assert }) => {
        assert.deepEqual(await problemsOf(route, [cases].flat(), setting, { inBoth }), [])
      })
    }
  })
}
