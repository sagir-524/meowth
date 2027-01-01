import Attachment from '#models/attachment'
import Account from '#models/account'
import Loan from '#models/loan'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { findBalance } from '#services/accounts/balance_service'
import { currentMonth, today } from '#utils/dates'
import { createLoan, type NewLoanInput } from '#services/loans/loan_service'
import { categoryTotals, monthTotals } from '#services/ledger/report_service'
import { browser, inertiaPage } from '#tests/helpers/browser'
import { createAccount, createPerson, giveAccess } from '#tests/helpers/ledger'
import { fakes } from '#tests/helpers/files'
import { DateTime } from 'luxon'
import { readdir, rm } from 'node:fs/promises'
import { firstMember, memberFor } from '#tests/helpers/households'
import type { Member } from '#services/members/member'

/** The first person, in the household that "createCategory" and "createPerson" use. Set before each test. */
let ours: Member

async function inOurHousehold() {
  ours = await firstMember()
}

/** The pages use the real date, so entries are dated today */
const TODAY = today()

type Upload = { name: string; content: Buffer }
const pdf: Upload = { name: 'slip.pdf', content: Buffer.from('%PDF-1.4\n%%EOF\n') }
const second: Upload = { name: 'receipt.pdf', content: Buffer.from('%PDF-1.5\n%%EOF\n') }

type LoanProps = {
  id: number
  person: string
  direction: string
  amount: number
  repaid: number
  outstanding: number
  settled: boolean
  predatesApp: boolean
  dueOn: string | null
}
type Entry = {
  id: number
  amount: number
  loan: { id: number; person: string; direction: string; part: string } | null
  attachments: { id: number; name: string }[]
}

const stored = () => readdir(attachmentsPath()).catch(() => [] as string[])

function multipart(fields: Record<string, string>, files: Upload[], removeIds: number[] = []) {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.append(name, value)
  removeIds.forEach((id, index) => body.append(`removeAttachmentIds[${index}]`, String(id)))
  files.forEach(({ name, content }, index) => {
    body.append(`attachments[${index}]`, new File([new Uint8Array(content)], name))
  })
  return body
}

/** The bank holds 1,00,000 paisa and cash 50,000 */
async function setup() {
  const person = await createPerson()
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  const bank = await createAccount({ openingBalance: 100_000 })
  const cash = await createAccount({ type: 'cash', openingBalance: 50_000 })
  // They are the first person's
  await giveAccess(bank, person, { view: true, spend: true })
  await giveAccess(cash, person, { view: true, spend: true })

  const loanFields = (fields: Record<string, string> = {}) => ({
    person: 'Rahim',
    direction: 'lent',
    amount: '300',
    date: TODAY,
    dueOn: '',
    note: '',
    accountId: String(bank.id),
    ...fields,
  })
  const repayment = (amount: string, fields: Record<string, string> = {}) => ({
    amount,
    date: TODAY,
    accountId: String(cash.id),
    note: '',
    ...fields,
  })

  const make = (fields: Partial<NewLoanInput> = {}) =>
    createLoan(
      {
        person: 'Rahim',
        direction: 'lent',
        amount: 30_000,
        date: TODAY,
        dueOn: null,
        note: null,
        accountId: bank.id,
        predatesApp: false,
        ...fields,
      },
      memberFor(person)
    )

  async function list() {
    const { props } = await inertiaPage(visit, '/loans')
    return {
      loans: props.loans as LoanProps[],
      totals: props.totals as { owedToUs: number; owedByUs: number },
    }
  }
  async function detail(id: number) {
    const { component, props } = await inertiaPage(visit, `/loans/${id}`)
    return {
      component,
      loan: props.loan as LoanProps,
      entries: props.entries as Entry[],
      rooms: props.rooms as Record<string, number>,
      canRepay: props.canRepay as boolean,
      errors: props.errors,
    }
  }
  /** The errors and toasts of the last refused or saved form */
  const page = (path = '/loans') => inertiaPage(visit, path)

  const balances = async () => [
    (await findBalance(bank.id))!.balance,
    (await findBalance(cash.id))!.balance,
  ]

  return { visit, person, bank, cash, loanFields, repayment, make, list, detail, page, balances }
}

test.group('Loans, signed out', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('sends {method} {path} to the login page and changes nothing')
    .with([
      { method: 'GET', path: '' },
      { method: 'GET', path: '/:id' },
      { method: 'POST', path: '' },
      { method: 'PUT', path: '/:id' },
      { method: 'DELETE', path: '/:id' },
      { method: 'POST', path: '/:id/repayments' },
      { method: 'PUT', path: '/:id/repayments/1' },
      { method: 'DELETE', path: '/:id/repayments/1' },
    ])
    .run(async ({ assert }, { method, path }) => {
      const home = await setup()
      const { loan } = await home.make()
      const visit = browser()
      await visit('/login')

      const url = `/loans${path.replace(':id', String(loan.id))}`
      const response = await visit(url, method === 'GET' ? undefined : {}, method)

      assert.equal(response.status, 302)
      assert.equal(response.headers.get('location'), '/login')
      assert.lengthOf(await Loan.all(), 1)
      assert.lengthOf(await Transaction.all(), 1)
    })
})

test.group('Loans', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)
  group.each.setup(() => () => rm(attachmentsPath(), { recursive: true, force: true }))

  test('lists loans with totals, and shows one with its entries', async ({ assert }) => {
    const home = await setup()

    await home.visit('/loans', home.loanFields({ dueOn: TODAY, note: 'For the roof' }))
    await home.visit(
      '/loans',
      home.loanFields({ person: 'Karim', direction: 'borrowed', amount: '1,000.50' })
    )

    const { loans, totals } = await home.list()
    assert.deepEqual(totals, { owedToUs: 30_000, owedByUs: 100_050 })
    const karim = loans.find((loan) => loan.person === 'Karim')!
    assert.include(karim, {
      direction: 'borrowed',
      amount: 100_050,
      repaid: 0,
      outstanding: 100_050,
      settled: false,
      predatesApp: false,
      dueOn: null,
    })
    assert.deepEqual(await home.balances(), [100_000 - 30_000 + 100_050, 50_000])

    const rahim = loans.find((loan) => loan.person === 'Rahim')!
    const shown = await home.detail(rahim.id)
    assert.equal(shown.component, 'loans/show')
    assert.equal(shown.loan.dueOn, TODAY)
    assert.lengthOf(shown.entries, 1)
    assert.deepEqual(shown.entries[0].loan, {
      id: rahim.id,
      person: 'Rahim',
      direction: 'lent',
      part: 'opening',
    })
    assert.deepEqual(shown.rooms, {})
    assert.isTrue(shown.canRepay)

    await Account.query().update({ archivedAt: DateTime.now() })
    const { canRepay } = await home.detail(rahim.id)
    assert.isFalse(canRepay)
  })

  test('answers 404 for the loan "{$self}"')
    .with(['999999', '0', '99999999999', 'abc'])
    .run(async ({ assert }, id) => {
      const home = await setup()

      const response = await home.visit(`/loans/${id}`)

      assert.equal(response.status, 404)
    })

  test('records a loan from before the app without moving money', async ({ assert }) => {
    const home = await setup()

    await home.visit('/loans', { ...home.loanFields(), predatesApp: '1', accountId: '' })

    const { loans, totals } = await home.list()
    assert.include(loans[0], { predatesApp: true, outstanding: 30_000 })
    assert.equal(totals.owedToUs, 30_000)
    assert.lengthOf(await Transaction.all(), 0)
    assert.deepEqual(await home.balances(), [100_000, 50_000])

    const response = await home.visit(
      `/loans/${loans[0].id}`,
      { ...home.loanFields({ person: 'Rahim Uddin' }), accountId: '' },
      'PUT'
    )
    assert.equal(response.status, 302)
    const { loan, entries } = await home.detail(loans[0].id)
    assert.include(loan, { person: 'Rahim Uddin', predatesApp: true })
    assert.lengthOf(entries, 0)
  })

  test('refuses files for a loan from before the app', async ({ assert }) => {
    const home = await setup()

    await home.visit('/loans', multipart({ ...home.loanFields(), predatesApp: '1' }, [pdf]), 'POST')

    const { props } = await home.page()
    assert.match(props.errors.attachments, /before the app/)
    assert.lengthOf(await Loan.all(), 0)
    assert.isEmpty(await stored())

    const { loan } = await home.make({ predatesApp: true, accountId: null })
    for (const body of [
      multipart(home.loanFields({ person: 'Changed' }), [pdf]),
      multipart(home.loanFields({ person: 'Changed' }), [], [1]),
    ]) {
      await home.visit(`/loans/${loan.id}`, body, 'PUT')
      const shown = await home.detail(loan.id)
      assert.match(shown.errors.attachments, /before the app/)
      assert.equal(shown.loan.person, 'Rahim')
    }
    assert.isEmpty(await stored())
  })

  test('takes repayments in parts, refuses too much and settles', async ({ assert }) => {
    const home = await setup()
    const { loan } = await home.make()
    const url = `/loans/${loan.id}/repayments`
    const from = `/loans/${loan.id}`

    await home.visit(url, home.repayment('100'), 'POST', from)
    let shown = await home.detail(loan.id)
    assert.include(shown.loan, { repaid: 10_000, outstanding: 20_000, settled: false })
    assert.isTrue(shown.canRepay)
    const first = shown.entries.find((entry) => entry.loan!.part === 'repayment')!
    assert.equal(shown.rooms[first.id], 30_000)

    await home.visit(url, multipart(home.repayment('200.01'), [pdf]), 'POST', from)
    shown = await home.detail(loan.id)
    assert.match(shown.errors.amount, /Only ৳200(\.00)? is still owed/)
    assert.include(shown.loan, { repaid: 10_000 })
    assert.lengthOf(shown.entries, 2)
    assert.lengthOf(await Attachment.all(), 0)
    assert.isEmpty(await stored())

    await home.visit(url, home.repayment('200'), 'POST', from)
    shown = await home.detail(loan.id)
    assert.include(shown.loan, { repaid: 30_000, outstanding: 0, settled: true })
    assert.isFalse(shown.canRepay)
    assert.deepEqual(await home.balances(), [70_000, 80_000])
    const { totals } = await home.list()
    assert.equal(totals.owedToUs, 0)
  })

  test('changes and deletes a repayment', async ({ assert }) => {
    const home = await setup()
    const { loan } = await home.make({ direction: 'borrowed' })
    const from = `/loans/${loan.id}`
    await home.visit(`${from}/repayments`, home.repayment('100'), 'POST', from)
    const { id: entry } = await Transaction.findByOrFail('loanPart', 'repayment')

    await home.visit(
      `${from}/repayments/${entry}`,
      home.repayment('301', { note: 'Too much' }),
      'PUT',
      from
    )
    let shown = await home.detail(loan.id)
    assert.match(shown.errors.amount, /Only ৳300(\.00)? is still owed/)
    assert.equal(shown.loan.repaid, 10_000)

    const saved = await home.visit(
      `${from}/repayments/${entry}`,
      home.repayment('300'),
      'PUT',
      from
    )
    assert.equal(saved.headers.get('location'), from)
    shown = await home.detail(loan.id)
    assert.isTrue(shown.loan.settled)

    await home.visit(`${from}/repayments/${entry}`, {}, 'DELETE', from)
    shown = await home.detail(loan.id)
    assert.include(shown.loan, { repaid: 0, outstanding: 30_000 })
    assert.deepEqual(await home.balances(), [130_000, 50_000])
  })

  test('answers 404 for a repayment of another loan, or the opening entry', async ({ assert }) => {
    const home = await setup()
    const { loan } = await home.make()
    const other = await home.make({ person: 'Karim' })
    await home.visit(`/loans/${other.loan.id}/repayments`, home.repayment('100'))
    const { id: theirs } = await Transaction.findByOrFail('loanPart', 'repayment')

    for (const entry of [theirs, other.opening!.id, 999_999, '99999999999']) {
      const url = `/loans/${loan.id}/repayments/${entry}`
      const changed = await home.visit(url, home.repayment('1'), 'PUT')
      assert.equal(changed.status, 404)
      const deleted = await home.visit(url, {}, 'DELETE')
      assert.equal(deleted.status, 404)
    }

    assert.lengthOf(await Transaction.all(), 3)
    const shown = await home.detail(other.loan.id)
    assert.equal(shown.loan.repaid, 10_000)
  })

  test('refuses to delete a loan until its repayments are gone', async ({ assert }) => {
    const home = await setup()
    const { loan } = await home.make()
    const from = `/loans/${loan.id}`
    await home.visit(`${from}/repayments`, home.repayment('100'), 'POST', from)

    const refused = await home.visit(from, {}, 'DELETE')
    assert.equal(refused.headers.get('location'), from)
    const page = await home.page(from)
    assert.equal(page.flash?.error, 'Delete the repayments first')
    assert.lengthOf(await Loan.all(), 1)

    const { id: entry } = await Transaction.findByOrFail('loanPart', 'repayment')
    await home.visit(`${from}/repayments/${entry}`, {}, 'DELETE', from)
    const deleted = await home.visit(from, {}, 'DELETE')

    assert.equal(deleted.headers.get('location'), '/loans')
    assert.lengthOf(await Loan.all(), 0)
    assert.lengthOf(await Transaction.all(), 0)
    assert.deepEqual(await home.balances(), [100_000, 50_000])
  })

  test('adds, opens and removes files on both kinds of entry', async ({ assert }) => {
    const home = await setup()

    await home.visit('/loans', multipart(home.loanFields(), [pdf]))
    const loan = await Loan.firstOrFail()
    const from = `/loans/${loan.id}`
    await home.visit(
      `${from}/repayments`,
      multipart(home.repayment('100'), [pdf, second]),
      'POST',
      from
    )

    const files = async (part: string) => {
      const { entries } = await home.detail(loan.id)
      return entries.find((entry) => entry.loan!.part === part)!
    }
    let opening = await files('opening')
    let repaid = await files('repayment')
    assert.lengthOf(opening.attachments, 1)
    assert.deepEqual(
      repaid.attachments.map((file) => file.name),
      ['slip.pdf', 'receipt.pdf']
    )
    assert.lengthOf(await stored(), 3)
    const opened = await home.visit(`/attachments/${repaid.attachments[1].id}`)
    assert.equal(opened.status, 200)
    assert.equal(await opened.text(), second.content.toString())

    await home.visit(
      from,
      multipart(home.loanFields(), [second], [opening.attachments[0].id]),
      'PUT'
    )
    await home.visit(
      `${from}/repayments/${repaid.id}`,
      multipart(home.repayment('100'), [], [repaid.attachments[0].id]),
      'PUT',
      from
    )
    opening = await files('opening')
    repaid = await files('repayment')
    assert.deepEqual(
      opening.attachments.map((file) => file.name),
      ['receipt.pdf']
    )
    assert.lengthOf(repaid.attachments, 1)
    assert.lengthOf(await stored(), 2)

    await home.visit(`${from}/repayments/${repaid.id}`, {}, 'DELETE', from)
    assert.lengthOf(await stored(), 1)
    await home.visit(from, {}, 'DELETE')
    assert.isEmpty(await stored())
    assert.lengthOf(await Attachment.all(), 0)
  })

  test('leaves no loan behind for {case}')
    .with([
      { case: 'a file of the wrong type', file: () => fakes[0], error: /cannot be attached/ },
      {
        case: 'a file over 10 MB',
        file: () => ({
          name: 'big.pdf',
          content: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(10 * 1024 * 1024)]),
        }),
        error: /larger than 10 MB/,
      },
    ])
    .run(async ({ assert }, { file, error }) => {
      const home = await setup()

      await home.visit('/loans', multipart(home.loanFields(), [pdf, file()]))

      const { props } = await home.page()
      assert.match(props.errors.attachments, error)
      assert.lengthOf(await Loan.all(), 0)
      assert.lengthOf(await Transaction.all(), 0)
      assert.isEmpty(await stored())
    })

  test('shows mistakes next to their fields', async ({ assert }) => {
    const home = await setup()

    await home.visit('/loans', home.loanFields({ person: '', amount: 'x', accountId: '' }))
    let { props } = await home.page()
    assert.containsSubset(Object.keys(props.errors), ['person', 'amount'])

    await home.visit('/loans', home.loanFields({ accountId: '' }))
    ;({ props } = await home.page())
    assert.equal(props.errors.accountId, 'Choose an account')
    assert.lengthOf(await Loan.all(), 0)
  })

  test('leaves the month figures and reports alone', async ({ assert }) => {
    const home = await setup()
    const month = currentMonth()
    const figures = async () => {
      const { props } = await home.page('/dashboard')
      return {
        totals: await monthTotals(ours, month),
        spending: await categoryTotals(ours, month, 'expense'),
        income: await categoryTotals(ours, month, 'income'),
        dashboard: props.summary,
      }
    }
    const before = await figures()

    await home.visit('/loans', home.loanFields())
    await home.visit('/loans', home.loanFields({ direction: 'borrowed' }))
    for (const loan of await Loan.all()) {
      await home.visit(`/loans/${loan.id}/repayments`, home.repayment('100'))
    }

    assert.lengthOf(await Transaction.all(), 4)
    assert.deepEqual(await figures(), before)
  })

  test('names the person and loan on entries in the list', async ({ assert }) => {
    const home = await setup()
    const { loan } = await home.make({ person: 'Karim', direction: 'borrowed' })
    await home.visit(`/loans/${loan.id}/repayments`, home.repayment('100'))

    for (const path of ['/transactions', '/dashboard']) {
      const { props } = await home.page(path)
      const entries = props.entries as Entry[]
      assert.deepEqual(
        entries.map((entry) => entry.loan),
        ['repayment', 'opening'].map((part) => ({
          id: loan.id,
          person: 'Karim',
          direction: 'borrowed',
          part,
        }))
      )
    }
  })
})
