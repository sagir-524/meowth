import Account from '#models/account'
import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { attachmentsPath, saveWithAttachments } from '#services/attachments/attachment_service'
import { addDays, today } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createOtherHousehold, createPerson, enter, memberFor } from '#tests/helpers/households'
import { cardFields, createAccount, createCategory } from '#tests/helpers/ledger'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PDF = '%PDF-1.4'
const dayOf = (date: string) => Number(date.slice(-2))

/**
 * Someone signed in at "Home", beside a household of strangers whose every name
 * and note has "Secret" in it
 */
async function signedInBesideAnother(cleanup: (work: () => Promise<void>) => void) {
  const person = await createPerson()
  const { household, owner } = await createOtherHousehold('Secret household')
  await owner.merge({ fullName: 'Secret owner' }).save()
  const theirs = memberFor(owner)
  const cash = await createAccount({ name: 'Purse', type: 'cash', userId: person.id })
  const food = await createCategory({ name: 'Food' })
  const secretCash = await createAccount({
    name: 'Secret cash',
    type: 'cash',
    userId: owner.id,
    openingBalance: 7_654_321,
  })
  // Its bill is due in five days, so "Coming up" would have it
  await createAccount({
    ...cardFields,
    name: 'Secret card',
    userId: owner.id,
    openingBalance: -2_468_135,
    statementDay: dayOf(today()),
    dueDay: dayOf(addDays(today(), 5)),
    createdAt: DateTime.now().minus({ days: 60 }),
  })
  const secretFood = await createCategory({ name: 'Secret food', householdId: household.id })

  const folder = await mkdtemp(join(tmpdir(), 'meowth-test-source-'))
  cleanup(async () => {
    await rm(folder, { recursive: true, force: true })
    await rm(attachmentsPath(), { recursive: true, force: true })
  })
  const tmpPath = join(folder, 'a.pdf')
  await writeFile(tmpPath, PDF)
  const entry = await saveWithAttachments(
    (client) =>
      createEntry(
        {
          type: 'expense',
          amount: 1_234_567,
          date: today(),
          note: 'Secret note',
          fromAccountId: secretCash.id,
          categoryId: secretFood.id,
        },
        theirs,
        { client }
      ),
    { add: [{ tmpPath, name: 'Secret.pdf', size: PDF.length }], removeIds: [] },
    theirs
  )
  const file = await Attachment.findByOrFail('transactionId', entry.id)

  const visit = await signIn(person.email)
  return { visit, person, cash, food, owner, household, theirs, secretCash, entry, file }
}

async function signIn(email: string) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password' })
  return visit
}

/** The errors or toast of the page that a refused request leads back to */
async function after(visit: Browser, path: string) {
  const { props, flash } = await inertiaPage(visit, path)

  return { errors: props.errors, error: flash?.error }
}

test.group('Entries of another household, over HTTP', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('are on no page, and neither are the accounts', async ({ assert, cleanup }) => {
    const { visit, secretCash, owner } = await signedInBesideAnother(cleanup)

    for (const path of [
      '/transactions',
      '/transactions?month=all',
      `/transactions?month=all&account=${secretCash.id}`,
      `/transactions?month=all&person=${owner.id}`,
      '/transactions?month=all&q=Secret',
      '/accounts',
      '/dashboard',
      '/scheduled',
      '/reports',
    ]) {
      const { component, props } = await inertiaPage(visit, path)
      assert.notEqual(component, 'errors/not_found', path)
      // What was asked for is given back, but nothing else
      const { filters, ...rest } = props
      const text = JSON.stringify(rest)
      for (const secret of ['Secret', owner.email, '1234567', '7654321', '6419754', '2468135']) {
        assert.notInclude(text, secret, path)
      }
    }
  })

  test('cannot be changed: {method} {path}')
    .with([
      { method: 'PUT', path: '/transactions/:entry' },
      { method: 'DELETE', path: '/transactions/:entry' },
      { method: 'PUT', path: '/accounts/:account' },
      { method: 'DELETE', path: '/accounts/:account' },
      { method: 'POST', path: '/accounts/:account/archive' },
      { method: 'POST', path: '/accounts/:account/restore' },
      { method: 'POST', path: '/accounts/:account/count' },
      { method: 'GET', path: '/attachments/:file' },
    ])
    .run(async ({ assert, cleanup }, { method, path }) => {
      const { visit, cash, food, secretCash, entry, file } = await signedInBesideAnother(cleanup)
      const url = path
        .replace(':entry', String(entry.id))
        .replace(':account', String(secretCash.id))
        .replace(':file', String(file.id))
      const theirRows = async () => {
        const rows = [
          await Transaction.findOrFail(entry.id),
          await Account.findOrFail(secretCash.id),
        ]
        return rows.map((row) => row.serialize())
      }
      const before = await theirRows()

      const response = await visit(
        url,
        method === 'GET'
          ? undefined
          : {
              type: 'expense',
              amount: '1',
              date: today(),
              fromAccountId: String(cash.id),
              categoryId: String(food.id),
              name: 'Mine',
              openingBalance: '1',
              countedAmount: '1',
            },
        method
      )

      assert.equal(response.status, 404)
      assert.notInclude(await response.text(), 'Secret')
      assert.deepEqual(await theirRows(), before)
      assert.lengthOf(await Transaction.all(), 1)
      assert.lengthOf(await Attachment.all(), 1)
    })

  test('their account takes no entry', async ({ assert, cleanup }) => {
    const { visit, cash, food, secretCash } = await signedInBesideAnother(cleanup)
    const details = { amount: '10', date: today() }

    await visit('/transactions', {
      ...details,
      type: 'expense',
      fromAccountId: String(secretCash.id),
      categoryId: String(food.id),
    })
    const expense = await after(visit, '/transactions')
    await visit('/transactions', {
      ...details,
      type: 'transfer',
      fromAccountId: String(cash.id),
      toAccountId: String(secretCash.id),
    })
    const transfer = await after(visit, '/transactions')

    assert.deepEqual(expense.errors, { fromAccountId: 'This account does not exist' })
    assert.deepEqual(transfer.errors, { toAccountId: 'This account does not exist' })
    assert.lengthOf(await Transaction.all(), 1)
  })

  test('their loan and its repayments give a 404', async ({ assert, cleanup }) => {
    const { visit, cash, theirs, secretCash } = await signedInBesideAnother(cleanup)
    const { loan } = await createLoan(
      {
        person: 'Secret friend',
        direction: 'lent',
        amount: 500,
        date: today(),
        dueOn: null,
        note: null,
        accountId: secretCash.id,
        predatesApp: false,
      },
      theirs
    )
    const input = { amount: 100, date: today(), accountId: secretCash.id, note: null }
    const entry = await addRepayment(loan.id, input, theirs)
    const body = {
      person: 'Mine',
      direction: 'lent',
      amount: '1',
      date: today(),
      accountId: String(cash.id),
    }

    for (const [method, path] of [
      ['GET', `/loans/${loan.id}`],
      ['PUT', `/loans/${loan.id}`],
      ['DELETE', `/loans/${loan.id}`],
      ['POST', `/loans/${loan.id}/repayments`],
      ['PUT', `/loans/${loan.id}/repayments/${entry.id}`],
      ['DELETE', `/loans/${loan.id}/repayments/${entry.id}`],
    ]) {
      const response = await visit(path, method === 'GET' ? undefined : body, method)
      assert.equal(response.status, 404, `${method} ${path}`)
    }
    await loan.refresh()
    assert.equal(loan.person, 'Secret friend')
    assert.lengthOf(await Transaction.query().where('loanId', loan.id), 2)
  })

  test('their file opens for them', async ({ assert, cleanup }) => {
    const { owner, file } = await signedInBesideAnother(cleanup)
    const visit = await signIn(owner.email)

    const response = await visit(`/attachments/${file.id}`)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), PDF)
  })

  test("an account's own link shows only entries of the open household", async ({
    assert,
    cleanup,
  }) => {
    const { visit, person, cash, food, household } = await signedInBesideAnother(cleanup)
    const spend = (categoryId: number, note: string, householdId: number) =>
      createEntry(
        {
          type: 'expense',
          amount: 100,
          date: today(),
          note,
          fromAccountId: cash.id,
          categoryId,
        },
        { id: person.id, householdId }
      )
    const home = person.currentHouseholdId!
    await spend(food.id, 'Rice', home)
    // The same person joins the other household and uses the same cash there
    await enter(person, household)
    const other = await createCategory({ name: 'Secret bills', householdId: household.id })
    await spend(other.id, 'Secret bill', household.id)
    await person.merge({ currentHouseholdId: home }).save()

    const page = await inertiaPage(visit, `/transactions?month=all&account=${cash.id}`)

    const entries = page.props.entries as { note: string }[]
    assert.deepEqual(
      entries.map(({ note }) => note),
      ['Rice']
    )
    assert.notInclude(JSON.stringify(page.props.totals), '200')
    // The balance is the real one: 0 - 100 - 100
    const { props } = await inertiaPage(visit, '/accounts')
    const accounts = props.accounts as { id: number; balance: number }[]
    assert.equal(accounts.find(({ id }) => id === cash.id)!.balance, -200)
  })
})
