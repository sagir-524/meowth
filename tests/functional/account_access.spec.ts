import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { errors as lucidErrors } from '@adonisjs/lucid'
import testUtils from '@adonisjs/core/services/test_utils'
import type { Rights } from '#services/access/account_access_service'
import { updateAccount } from '#services/accounts/account_service'
import { today } from '#utils/dates'
import {
  countCash,
  createEntry,
  deleteEntry,
  updateEntry,
  type EntryInput,
} from '#services/ledger/ledger_service'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  deleteRepayment,
  updateLoan,
  updateRepayment,
} from '#services/loans/loan_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import { createScheduledItem } from '#services/planning/scheduled_item_service'
import { inertiaPage, type Browser } from '#tests/helpers/browser'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
  insertEntry,
} from '#tests/helpers/ledger'
import { createOtherHousehold, memberFor } from '#tests/helpers/households'
import { takingBack } from '#tests/helpers/private_household'
import { signedIn } from '#tests/helpers/reports'
import AccountException from '#exceptions/account_exception'
import LedgerException from '#exceptions/ledger_exception'
import LoanException from '#exceptions/loan_exception'

/**
 * What the app answers when someone uses an account that is not theirs. Which
 * rights each action needs is in "tests/unit/account_access.spec.ts".
 */

const date = today()
const CANNOT_USE = 'You cannot add expenses to "Shared cash". Its owner can allow it'
const CANNOT_CHANGE =
  'You cannot change or delete this entry, because you cannot add expenses to "Shared cash"'
const CANNOT_MANAGE_LOAN = 'You cannot change this loan. Whoever added it can let you manage it'
const CANNOT_MANAGE = 'You cannot change "Shared cash". Its owner can let you manage it'

/** "owner" has entries of each kind on their cash, and someone else is signed in */
async function setup() {
  const owner = await createPerson({ fullName: 'Owner' })
  const { visit, person } = await signedIn()
  const by = memberFor(owner)
  const cash = await createAccount({
    name: 'Shared cash',
    type: 'cash',
    userId: owner.id,
    openingBalance: 777_777,
  })
  const own = await createAccount({ name: 'Own', userId: person.id, openingBalance: 50_000 })
  const food = await createCategory()
  const salary = await createCategory({ kind: 'income' })
  const details = { date, note: null }
  const loan = { ...details, person: 'Rahim', direction: 'lent' as const, dueOn: null }
  const lent = await createLoan(
    { ...loan, amount: 1_000, accountId: cash.id, predatesApp: false },
    by
  )
  const unpaid = await createLoan(
    { ...loan, amount: 1_000, accountId: cash.id, predatesApp: false },
    by
  )

  return {
    owner,
    visit,
    person,
    cash,
    own,
    food,
    salary,
    expense: await createEntry(
      { ...details, type: 'expense', amount: 100, fromAccountId: cash.id, categoryId: food.id },
      by
    ),
    income: await createEntry(
      { ...details, type: 'income', amount: 4_200, toAccountId: cash.id, categoryId: salary.id },
      by
    ),
    lent: lent.loan,
    unpaid: unpaid.loan,
    repayment: await addRepayment(
      lent.loan.id,
      { ...details, amount: 300, accountId: cash.id },
      by
    ),
    cost: await createScheduledItem(
      {
        name: 'Rent',
        amount: 500,
        categoryId: food.id,
        accountId: null,
        frequency: 'monthly',
        nextDueOn: date,
        note: null,
      },
      by
    ),
    give: (rights: Partial<Rights>) => giveAccess(cash, person, rights),
    /** Lets them manage a loan, which is more than the rights on its account */
    letManage: ({ id }: { id: number }) =>
      setSharing(
        id,
        { everyone: false, people: [{ userId: person.id, shared: true, manage: true }] },
        by
      ),
  }
}

/** What the owner recorded, but for expenses, exists only for those who see the balance */
const SEEN: Partial<Rights> = { view: true }

type Setup = Awaited<ReturnType<typeof setup>>

async function stored() {
  const tables = ['transactions', 'accounts', 'loans', 'scheduled_items', 'attachments']
  const rows = []
  for (const table of tables) rows.push(await db.from(table).select('*').orderBy('id'))

  return rows
}

const strings = (values: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)]))

const money = { amount: '5', date, note: '' }

/** Requests that the forms and buttons send, and where the refusal shows */
const REFUSED: [
  title: string,
  method: string,
  path: (s: Setup) => string,
  body: (s: Setup) => Record<string, unknown>,
  /** The field, or null for a toast after a button without a form */
  field: string | null,
  message: string,
  /** What they need to get that far. Without it, the answer is a 404. If missing, see PRIVATE. */
  rights?: Partial<Rights>,
][] = [
  [
    'an expense',
    'POST',
    () => '/transactions',
    (s) => ({ ...money, type: 'expense', fromAccountId: s.cash.id, categoryId: s.food.id }),
    'fromAccountId',
    CANNOT_USE,
  ],
  [
    'an income',
    'POST',
    () => '/transactions',
    (s) => ({ ...money, type: 'income', toAccountId: s.cash.id, categoryId: s.salary.id }),
    'toAccountId',
    CANNOT_USE,
  ],
  [
    'a transfer out',
    'POST',
    () => '/transactions',
    (s) => ({ ...money, type: 'transfer', fromAccountId: s.cash.id, toAccountId: s.own.id }),
    'fromAccountId',
    CANNOT_USE,
  ],
  [
    'a changed entry',
    'PUT',
    (s) => `/transactions/${s.expense.id}`,
    (s) => ({ ...money, type: 'expense', fromAccountId: s.own.id, categoryId: s.food.id }),
    'entry',
    CANNOT_CHANGE,
  ],
  [
    'a deleted entry',
    'DELETE',
    (s) => `/transactions/${s.expense.id}`,
    () => ({}),
    null,
    CANNOT_CHANGE,
  ],
  [
    'a loan',
    'POST',
    () => '/loans',
    (s) => ({ ...money, person: 'A', direction: 'lent', accountId: s.cash.id }),
    'accountId',
    CANNOT_USE,
  ],
  [
    'a borrowed loan',
    'POST',
    () => '/loans',
    (s) => ({ ...money, person: 'A', direction: 'borrowed', accountId: s.cash.id }),
    'accountId',
    CANNOT_USE,
  ],
  [
    'a changed loan',
    'PUT',
    (s) => `/loans/${s.lent.id}`,
    (s) => ({ ...money, person: 'A', direction: 'lent', accountId: s.own.id }),
    'loan',
    CANNOT_MANAGE_LOAN,
    SEEN,
  ],
  [
    'a deleted loan',
    'DELETE',
    (s) => `/loans/${s.unpaid.id}`,
    () => ({}),
    null,
    CANNOT_MANAGE_LOAN,
    SEEN,
  ],
  [
    'a repayment',
    'POST',
    (s) => `/loans/${s.lent.id}/repayments`,
    (s) => ({ ...money, accountId: s.cash.id }),
    'accountId',
    CANNOT_USE,
    SEEN,
  ],
  [
    'a changed repayment',
    'PUT',
    (s) => `/loans/${s.lent.id}/repayments/${s.repayment.id}`,
    (s) => ({ ...money, accountId: s.own.id }),
    'repayment',
    CANNOT_CHANGE,
    SEEN,
  ],
  [
    'a deleted repayment',
    'DELETE',
    (s) => `/loans/${s.lent.id}/repayments/${s.repayment.id}`,
    () => ({}),
    null,
    CANNOT_CHANGE,
    SEEN,
  ],
  [
    'a planned cost',
    'POST',
    () => '/scheduled',
    (s) => ({
      ...{ name: 'A', amount: '5', frequency: 'monthly', nextDueOn: date },
      ...{ accountId: s.cash.id, categoryId: s.food.id },
    }),
    'accountId',
    CANNOT_USE,
  ],
  [
    'an account set on a cost',
    'PUT',
    (s) => `/scheduled/${s.cost.id}`,
    (s) => ({
      ...{ name: 'A', amount: '5', frequency: 'monthly', nextDueOn: date },
      ...{ accountId: s.cash.id, categoryId: s.food.id },
    }),
    'accountId',
    CANNOT_USE,
  ],
  [
    'a paid cost',
    'POST',
    (s) => `/scheduled/${s.cost.id}/pay`,
    (s) => ({ dueOn: date, amount: '5', date, fromAccountId: s.cash.id }),
    'fromAccountId',
    CANNOT_USE,
  ],
  [
    'a changed account',
    'PUT',
    (s) => `/accounts/${s.cash.id}`,
    () => ({ name: 'Mine', openingBalance: '1' }),
    'account',
    CANNOT_MANAGE,
  ],
  [
    'a cash count',
    'POST',
    (s) => `/accounts/${s.cash.id}/count`,
    () => ({ countedAmount: '1' }),
    'countedAmount',
    'You cannot count "Shared cash"',
  ],
  [
    'an archived account',
    'POST',
    (s) => `/accounts/${s.cash.id}/archive`,
    () => ({}),
    null,
    CANNOT_MANAGE,
  ],
  [
    'a restored account',
    'POST',
    (s) => `/accounts/${s.cash.id}/restore`,
    () => ({}),
    null,
    CANNOT_MANAGE,
  ],
  [
    'a deleted account',
    'DELETE',
    (s) => `/accounts/${s.cash.id}`,
    () => ({}),
    null,
    'Only its owner can delete "Shared cash"',
  ],
]

/** What they are told instead while the account is private to them. For others, a 404. */
const PRIVATE: Record<string, string> = {
  [CANNOT_USE]: 'This account does not exist',
  [CANNOT_CHANGE]:
    'You cannot change or delete this entry, because you cannot add expenses to a private account',
}

test.group('Account access, over HTTP', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  for (const [title, method, path, body, field, message, rights] of REFUSED) {
    test(`refuses ${title} next to what is wrong`, async ({ assert }) => {
      const all = await setup()
      const before = await stored()
      const assertTold = async (told: string) => {
        const response = await all.visit(path(all), strings(body(all)), method, '/household')
        assert.equal(response.status, 302)

        const { props, flash } = await inertiaPage(all.visit, '/household')
        if (field) assert.deepEqual(props.errors, { [field]: told })
        else assert.equal(flash?.error, told)
        assert.isUndefined(flash?.success)
        assert.deepEqual(await stored(), before)
      }

      if (!rights && PRIVATE[message]) await assertTold(PRIVATE[message])
      else {
        const unseen = await all.visit(path(all), strings(body(all)), method, '/household')
        assert.equal(unseen.status, 404)
      }
      // To see its balance is enough to know its name
      await all.give(rights ?? SEEN)
      await assertTold(message)
    })
  }

  test('refuses a file for an entry of an account that is not theirs', async ({ assert }) => {
    const { visit, expense, cash, food } = await setup()
    const form = new FormData()
    const fields = { ...money, type: 'expense', fromAccountId: cash.id, categoryId: food.id }
    for (const [key, value] of Object.entries(fields)) form.append(key, String(value))
    form.append('attachments[0]', new File(['%PDF-1.4 new'], 'new.pdf'))

    await visit(`/transactions/${expense.id}`, form, 'PUT', '/household')

    const { props } = await inertiaPage(visit, '/household')
    assert.deepEqual(props.errors, { entry: PRIVATE[CANNOT_CHANGE] })
    assert.lengthOf(await Attachment.all(), 0)
  })

  test('answers every guess of a hidden opening balance alike', async ({ assert }) => {
    const { visit, person, owner, cash, give } = await setup()
    const visa = await createAccount({
      ...cardFields,
      name: 'Visa',
      userId: owner.id,
      openingBalance: -4_000,
    })
    await give({ manage: true })
    await giveAccess(visa, person, { manage: true })
    const answer = async (id: number, body: Record<string, string>) => {
      const response = await visit(`/accounts/${id}`, body, 'PUT', '/household')
      const { props, flash } = await inertiaPage(visit, '/household')
      return [response.status, response.headers.get('location'), props.errors, flash]
    }

    const without = await answer(cash.id, { name: 'Purse' })
    assert.deepEqual(without, [302, '/accounts', {}, { success: 'Saved "Purse"' }])
    for (const openingBalance of ['7777.77', '1', '', 'abc', '99999999999999']) {
      assert.deepEqual(await answer(cash.id, { name: 'Purse', openingBalance }), without)
    }

    const days = { name: 'Visa', statementDay: '3', dueDay: '4' }
    const card = await answer(visa.id, days)
    assert.deepEqual(card, [302, '/accounts', {}, { success: 'Saved "Visa"' }])
    for (const figures of [
      { amountOwed: '40', creditLimit: '50000', openingSide: 'owed' },
      { amountOwed: '1', creditLimit: '1', openingSide: 'overpaid' },
      { amountOwed: 'abc', creditLimit: '-1', openingSide: 'x' },
    ]) {
      assert.deepEqual(await answer(visa.id, { ...days, ...figures }), card)
    }

    await cash.refresh()
    await visa.refresh()
    assert.equal(cash.openingBalance, 777_777)
    assert.deepEqual([visa.openingBalance, visa.creditLimit, visa.dueDay], [-4_000, 5_000_000, 4])
    // Whoever sees the balance has to send it, and can change it
    await give({ manage: true, view: true })
    const [, , errors] = await answer(cash.id, { name: 'Purse' })
    assert.deepEqual(errors, { openingBalance: 'Enter the opening balance' })
    await answer(cash.id, { name: 'Purse', openingBalance: '5' })
    await cash.refresh()
    assert.equal(cash.openingBalance, 500)
  })

  test('names no hidden amount after a deletion or a refused count', async ({ assert }) => {
    const { visit, cash, income, expense, unpaid, repayment, lent, give, letManage } = await setup()
    const flashAfter = async (path: string) => {
      await visit(path, {}, 'DELETE', '/household')
      const { flash } = await inertiaPage(visit, '/household')
      return flash
    }
    await give({ spend: true, manage: true })

    for (const path of [
      `/transactions/${income.id}`,
      `/loans/${lent.id}/repayments/${repayment.id}`,
      `/loans/${unpaid.id}`,
    ]) {
      const response = await visit(path, {}, 'DELETE', '/household')
      assert.equal(response.status, 404)
      const { flash } = await inertiaPage(visit, '/household')
      assert.deepEqual(flash, {})
    }
    // Everyone may see the expenses of the household
    assert.deepEqual(await flashAfter(`/transactions/${expense.id}`), {
      success: 'Deleted expense of ৳1.00',
    })

    await visit(`/accounts/${cash.id}/count`, { countedAmount: '1' }, 'POST', '/household')
    const { props } = await inertiaPage(visit, '/household')
    assert.deepEqual(props.errors, {
      countedAmount: 'You cannot count "Shared cash", because you cannot see its balance',
    })

    await give({ spend: true, view: true })
    assert.deepEqual(await flashAfter(`/transactions/${income.id}`), {
      success: 'Deleted income of ৳42.00',
    })
    assert.deepEqual(await flashAfter(`/loans/${lent.id}/repayments/${repayment.id}`), {
      success: 'Deleted repayment of ৳3.00',
    })
    await letManage(lent)
    assert.deepEqual(await flashAfter(`/loans/${lent.id}`), {
      success: 'Deleted the loan of ৳10.00',
    })
  })

  test('lets them do what they were given', async ({ assert }) => {
    const { visit, person, cash, food, give } = await setup()
    await give({ spend: true, view: true, manage: true })
    const entry = { ...money, type: 'expense', fromAccountId: cash.id, categoryId: food.id }

    await visit('/transactions', strings(entry), 'POST', '/household')
    const saved = await Transaction.findByOrFail('createdBy', person.id)
    assert.deepEqual([saved.fromAccountId, saved.amount], [cash.id, 500])

    await visit(`/accounts/${cash.id}/count`, { countedAmount: '100' }, 'POST', '/household')
    const { flash } = await inertiaPage(visit, '/household')
    assert.match(flash!.success, /^Recorded ৳/)
  })
})

/** All eight ways to set the switches */
const COMBINATIONS: Rights[] = [false, true].flatMap((view) =>
  [false, true].flatMap((spend) => [false, true].map((manage) => ({ view, spend, manage })))
)

/** Whether a service takes a write, which is taken back */
async function accepts(write: () => Promise<unknown>) {
  return takingBack(async () => {
    try {
      await write()
      return true
    } catch (error) {
      // The last is for an account that is private to them
      const refusals = [
        LedgerException,
        LoanException,
        AccountException,
        lucidErrors.E_ROW_NOT_FOUND,
      ]
      if (refusals.some((refusal) => error instanceof refusal)) return false
      throw error
    }
  })
}

type ShownAccount = {
  id: number
  access: Rights
  given: (Rights & { userId: number })[] | null
  canSpend?: boolean
}

type ShownEntry = { id: number; type: string; canChange: boolean }

async function accountsSeen(visit: Browser) {
  const { props } = await inertiaPage(visit, '/accounts')
  const { accounts: choices } = props.entryForm as { accounts: ShownAccount[] }
  const listed = props.accounts as ShownAccount[]

  return {
    listed: (id: number) => listed.find((account) => account.id === id)!,
    choice: (id: number) => choices.find((account) => account.id === id)!,
  }
}

/** Sends the access dialog, and gives the page that shows what came of it */
async function share(visit: Browser, accountId: number, people: unknown) {
  const body = { people } as unknown as Record<string, string>
  const response = await visit(`/accounts/${accountId}/access`, body, 'PUT', '/household')
  const after = response.status === 302 ? await inertiaPage(visit, '/household') : null

  return {
    status: response.status,
    errors: after?.props.errors ?? {},
    success: after?.flash?.success,
  }
}

const permissions = () =>
  db
    .from('account_permissions')
    .select('account_id', 'user_id', 'can_view', 'can_spend', 'can_manage')
    .orderBy(['account_id', 'user_id'])

/** Someone who is signed in, with an account and another member of the household */
async function sharing() {
  const { visit, person } = await signedIn()
  const member = await createPerson({ fullName: 'Member' })
  const account = await createAccount({ name: 'Bank', userId: person.id })
  const entry = (userId: number, rights: Partial<Rights> = {}) => ({
    userId,
    ...{ view: false, spend: false, manage: false },
    ...rights,
  })

  return { visit, person, member, account, entry }
}

test.group('The access dialog', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('saves what its owner sets, and nothing allowed keeps no row', async ({ assert }) => {
    const { visit, member, account, entry } = await sharing()
    const other = await createPerson()

    const saved = await share(visit, account.id, [
      entry(other.id, { manage: true }),
      entry(member.id, { view: true, spend: true }),
    ])
    assert.equal(saved.success, 'Saved who can use "Bank"')
    assert.lengthOf(await permissions(), 2)
    const { listed } = await accountsSeen(visit)
    assert.deepEqual(listed(account.id).given, [
      { userId: member.id, view: true, spend: true, manage: false },
      { userId: other.id, view: false, spend: false, manage: true },
    ])

    await share(visit, account.id, [entry(member.id), entry(other.id)])
    assert.deepEqual(await permissions(), [])
    const after = await accountsSeen(visit)
    assert.deepEqual(after.listed(account.id).given, [])
  })

  test('is refused to anyone but the owner', async ({ assert }) => {
    const { visit, person, member, entry } = await sharing()
    const theirs = await createAccount({ name: 'Theirs', userId: member.id })
    // Even with every right on it
    await giveAccess(theirs, person, { view: true, spend: true, manage: true })
    const before = await permissions()

    const refused = await share(visit, theirs.id, [entry(person.id, { view: true })])

    assert.deepEqual(refused.errors, {
      account: 'Only its owner can change who may use "Theirs"',
    })
    assert.isUndefined(refused.success)
    assert.deepEqual(await permissions(), before)
  })

  test('saves all of the people or none', async ({ assert }) => {
    const { visit, person, member, account, entry } = await sharing()
    const { owner: stranger } = await createOtherHousehold()
    const allowed = entry(member.id, { view: true })

    for (const [userId, message] of [
      [stranger.id, 'This person is not in this household'],
      [2_000_000_000, 'This person is not in this household'],
      [person.id, 'You can do everything with your own account'],
    ] as const) {
      const refused = await share(visit, account.id, [allowed, entry(userId, { view: true })])

      assert.deepEqual(refused.errors, { person: message })
      assert.deepEqual(await permissions(), [])
    }
  })

  test('refuses what is malformed', async ({ assert }) => {
    const { visit, member, account, entry } = await sharing()
    const malformed = [
      undefined,
      [],
      'all',
      [{ userId: member.id, view: true }],
      [{ ...entry(member.id), view: 'yes please' }],
      [entry(member.id), entry(member.id, { view: true })],
      [{ ...entry(member.id), userId: 'me' }],
      [{ ...entry(member.id), userId: -1 }],
    ]

    for (const people of malformed) {
      const refused = await share(visit, account.id, people)

      assert.isNotEmpty(refused.errors, JSON.stringify(people))
      assert.isUndefined(refused.success)
    }
    assert.deepEqual(await permissions(), [])
  })

  test('tells who has access to the owner of the account only', async ({ assert }) => {
    const all = await setup()
    const third = await createPerson()
    await giveAccess(all.cash, third, { view: true, spend: true })
    await all.give({ view: true, spend: true, manage: true })

    const { props } = await inertiaPage(all.visit, '/accounts')
    const listed = props.accounts as ShownAccount[]
    const cash = listed.find(({ id }) => id === all.cash.id)!
    assert.isNull(cash.given)
    assert.deepEqual(cash.access, { view: true, spend: true, manage: true })
    // Their own, which nobody else was given anything on
    assert.deepEqual(listed.find(({ id }) => id === all.own.id)!.given, [])

    const dashboard = await inertiaPage(all.visit, '/dashboard')
    const shown = dashboard.props.accounts as object[]
    assert.isNotEmpty(shown)
    // It has no use for them, so it gets nobody's, not even one's own
    for (const account of shown) {
      assert.notProperty(account, 'given')
      assert.notProperty(account, 'access')
    }
  })
})

test.group('What the screens offer', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.timeout(30_000)

  for (const rights of COMBINATIONS) {
    const named = Object.entries(rights)
      .filter(([, on]) => on)
      .map(([name]) => name)

    test(`is what the services accept, with: ${named.join(', ') || 'nothing'}`, async ({
      assert,
    }) => {
      const all = await setup()
      const { visit, person, cash, own, food } = all
      const me = memberFor(person)
      await all.give(rights)
      // Into their own account, and out of it into the other one
      const both = { type: 'transfer' as const, amount: 10, date, note: null }
      await createEntry(
        { ...both, fromAccountId: cash.id, toAccountId: own.id },
        memberFor(all.owner)
      )
      await insertEntry({
        ...both,
        fromAccountId: own.id,
        toAccountId: cash.id,
        createdBy: all.owner.id,
      })

      const seen = await accountsSeen(visit)
      // Without any right, the page does not have it
      const listed = named.length ? seen.listed(cash.id).access : undefined
      if (!named.length) assert.isUndefined(seen.listed(cash.id))
      assert.deepEqual(listed, named.length ? rights : undefined)
      assert.equal(
        rights.manage,
        await accepts(() => updateAccount(cash.id, { name: 'Shared cash' }, me))
      )
      assert.equal(
        rights.manage && rights.view,
        await accepts(() => countCash({ accountId: cash.id, countedAmount: 5 }, me))
      )
      for (const account of [cash, own]) {
        const spent = { type: 'expense' as const, amount: 5, date, note: null }
        assert.equal(
          seen.choice(account.id).canSpend,
          await accepts(() =>
            createEntry({ ...spent, fromAccountId: account.id, categoryId: food.id }, me)
          )
        )
      }

      const list = await inertiaPage(visit, '/transactions?month=all')
      const dashboard = await inertiaPage(visit, '/dashboard')
      const entries = list.props.entries as ShownEntry[]
      for (const shown of [...entries, ...(dashboard.props.entries as ShownEntry[])]) {
        if (shown.type === 'loan') continue
        const entry = await Transaction.findOrFail(shown.id)
        const input = {
          type: entry.type,
          amount: entry.amount,
          date: entry.date,
          note: entry.note,
          fromAccountId: entry.fromAccountId,
          toAccountId: entry.toAccountId,
          categoryId: entry.categoryId,
        } as EntryInput

        const changed = await accepts(() => updateEntry(entry.id, input, me))
        const deleted = await accepts(() => deleteEntry(entry.id, me))
        assert.deepEqual([changed, deleted], [shown.canChange, shown.canChange], shown.type)
      }
      assert.isNotEmpty(entries)

      // Lent by the owner, who lets them manage the loans, so they see them in any case
      for (const loan of [all.lent, all.unpaid]) await all.letManage(loan)
      const page = await inertiaPage(visit, `/loans/${all.lent.id}`)
      const may = page.props.may as Record<'change' | 'money' | 'delete' | 'share', boolean>
      const loan = {
        person: 'Rahim',
        direction: 'lent' as const,
        amount: 1_000,
        date,
        dueOn: null,
        note: null,
        accountId: cash.id,
      }
      const input = { ...loan, person: 'Karim', note: 'New' }
      assert.equal(may.change, await accepts(() => updateLoan(all.lent.id, input, me)))
      const more = { ...loan, amount: 2_000 }
      assert.equal(may.money, await accepts(() => updateLoan(all.lent.id, more, me)))
      assert.equal(
        may.share,
        await accepts(() => setSharing(all.lent.id, { everyone: true, people: [] }, me))
      )
      const unpaid = await inertiaPage(visit, `/loans/${all.unpaid.id}`)
      assert.equal(
        (unpaid.props.may as typeof may).delete,
        await accepts(() => deleteLoan(all.unpaid.id, me))
      )
      const repayment = (page.props.entries as ShownEntry[]).find(
        ({ id }) => id === all.repayment.id
      )!
      const paid = { amount: 300, date, accountId: cash.id, note: null }
      assert.equal(
        repayment.canChange,
        await accepts(() => updateRepayment(repayment.id, paid, me))
      )
      assert.equal(repayment.canChange, await accepts(() => deleteRepayment(repayment.id, me)))
    })
  }

  test('goes by each entry of a loan that uses two accounts', async ({ assert }) => {
    const all = await setup()
    await all.give({ view: true })
    await giveAccess(all.own, all.owner, { spend: true })
    await addRepayment(
      all.unpaid.id,
      { amount: 100, date, accountId: all.own.id, note: null },
      memberFor(all.owner)
    )

    const { props } = await inertiaPage(all.visit, `/loans/${all.unpaid.id}`)

    assert.deepEqual(props.may, { change: false, money: false, delete: false, share: false })
    const entries = props.entries as (ShownEntry & { loan: { part: string } })[]
    assert.sameDeepMembers(
      entries.map(({ canChange, loan }) => [loan.part, canChange]),
      [
        ['opening', false],
        ['repayment', true],
      ]
    )
  })

  test('lets whoever added a loan from before the app change it', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const { loan } = await createLoan(
      {
        person: 'Karim',
        direction: 'lent',
        amount: 500,
        date,
        dueOn: null,
        note: null,
        accountId: null,
        predatesApp: true,
      },
      memberFor(person)
    )

    const { props } = await inertiaPage(visit, `/loans/${loan.id}`)

    assert.deepEqual(props.may, { change: true, money: true, delete: true, share: true })
  })
})
