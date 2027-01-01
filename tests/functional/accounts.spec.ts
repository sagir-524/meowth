import type User from '#models/user'
import Account from '#models/account'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import testUtils from '@adonisjs/core/services/test_utils'
import { findBalance } from '#services/accounts/balance_service'
import Transaction from '#models/transaction'
import { today } from '#utils/dates'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { queriesOf } from '#tests/helpers/queries'
import {
  cardFields,
  createAccount as account,
  createCategory,
  createPerson,
  giveAccess,
  insertEntry,
} from '#tests/helpers/ledger'

type Row = {
  id: number
  name: string
  type: string
  userId: number
  balance: number
  archived: boolean
  hasEntries: boolean
  card: { owed: number; available: number; overpaid: number } | null
}

async function signedIn() {
  const person = await createPerson()
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return { visit, person }
}

async function accountsPage(visit: Browser) {
  const page = await inertiaPage(visit, '/accounts')

  return {
    ...page,
    accounts: page.props.accounts as Row[],
    totals: page.props.totals as { money: number; cardsOwed: number },
  }
}

async function assertSaved(assert: Assert, visit: Browser, message: string) {
  const { flash, props } = await accountsPage(visit)
  assert.deepEqual(props.errors, {})
  assert.equal(flash?.success, message)
}

async function errorsAfter(visit: Browser) {
  const { props } = await accountsPage(visit)
  return props.errors
}

async function balanceOf(id: number) {
  const { balance } = (await findBalance(id))!
  return balance
}

async function spend(accountId: number, amount: number, person: User) {
  const category = await createCategory()
  await insertEntry({
    type: 'expense',
    amount,
    date: today(),
    fromAccountId: accountId,
    categoryId: category.id,
    createdBy: person.id,
  })
}

const bankForm = { type: 'bank', name: 'City', openingBalance: '1,000.50' }
const cardForm = {
  type: 'card',
  name: 'Visa',
  amountOwed: '600',
  creditLimit: '500',
  statementDay: '5',
  dueDay: '31',
}

test.group('Accounts, signed out', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('sends {method} {path} to the login page and changes nothing')
    .with([
      { method: 'GET', path: '' },
      { method: 'POST', path: '' },
      { method: 'PUT', path: '/:id' },
      { method: 'DELETE', path: '/:id' },
      { method: 'POST', path: '/:id/archive' },
      { method: 'POST', path: '/:id/restore' },
      { method: 'POST', path: '/:id/count' },
    ])
    .run(async ({ assert }, { method, path }) => {
      const cash = await account({ type: 'cash', name: 'Untouched' })
      const visit = browser()
      await visit('/login')

      const response = await visit(
        `/accounts${path.replace(':id', String(cash.id))}`,
        method === 'GET' ? undefined : { ...bankForm, countedAmount: '5' },
        method
      )

      assert.equal(response.headers.get('location'), '/login')
      await cash.refresh()
      assert.equal(cash.name, 'Untouched')
      assert.isNull(cash.archivedAt)
      assert.equal(await balanceOf(cash.id), 0)
      assert.lengthOf(await Account.all(), 1)
    })
})

test.group('Accounts', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('lists accounts with balances, card figures and totals', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const bank = await account({ name: 'A', openingBalance: 10_000 })
    await account({ name: 'B', ...cardFields, openingBalance: -6_000_000 })
    await spend(bank.id, 2_500, person)

    const page = await accountsPage(visit)

    assert.equal(page.component, 'accounts/index')
    assert.deepEqual(
      page.accounts.map((row) => [row.name, row.balance, row.hasEntries]),
      [
        ['A', 7_500, true],
        ['B', -6_000_000, false],
      ]
    )
    assert.deepInclude(page.accounts[1].card, { owed: 6_000_000, available: -1_000_000 })
    assert.deepEqual(page.totals, { money: 7_500, cardsOwed: 6_000_000 })
  })

  test('adds a bank account from taka text', async ({ assert }) => {
    const { visit } = await signedIn()

    const response = await visit('/accounts', bankForm)

    assert.equal(response.headers.get('location'), '/accounts')
    await assertSaved(assert, visit, 'Added "City"')
    const city = await Account.findByOrFail('name', 'City')
    assert.equal(city.openingBalance, 100_050)
  })

  test('adds a card, storing what is owed as a negative balance', async ({ assert }) => {
    const { visit } = await signedIn()

    await visit('/accounts', cardForm)

    await assertSaved(assert, visit, 'Added "Visa"')
    const card = await Account.findByOrFail('name', 'Visa')
    assert.deepEqual(
      [card.openingBalance, card.creditLimit, card.statementDay, card.dueDay],
      [-60_000, 50_000, 5, 31]
    )
  })

  test('gives a new account to the person signed in, whatever is sent', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const other = await createPerson()

    await visit('/accounts', { ...bankForm, userId: String(other.id) })
    await visit('/accounts', { type: 'cash', name: 'Jar', openingBalance: '-5' })

    const accounts = await Account.all()
    assert.lengthOf(accounts, 2)
    assert.isTrue(accounts.every((item) => item.userId === person.id))
  })

  test("shows another person's account once they give a right, but refuses to change it", async ({
    assert,
  }) => {
    const { visit, person } = await signedIn()
    const { id: userId } = await createPerson()
    const cash = await account({ type: 'cash', name: 'Theirs', openingBalance: 500, userId })
    const old = await account({ name: 'Old', userId, archivedAt: DateTime.now() })

    const { accounts: known } = await accountsPage(visit)
    assert.deepEqual(known, [])
    const unknown = await visit(`/accounts/${cash.id}`, { name: 'Mine' }, 'PUT')
    assert.equal(unknown.status, 404)
    for (const one of [cash, old]) await giveAccess(one, person, { view: true })

    const { accounts } = await accountsPage(visit)
    assert.deepEqual(
      accounts.map((row) => [row.name, row.userId]),
      [
        ['Old', userId],
        ['Theirs', userId],
      ]
    )

    await visit(`/accounts/${cash.id}`, { name: 'Mine', openingBalance: '1' }, 'PUT')
    assert.deepEqual(await errorsAfter(visit), {
      account: 'You cannot change "Theirs". Its owner can let you manage it',
    })

    await visit(`/accounts/${cash.id}/count`, { countedAmount: '1' })
    assert.deepEqual(await errorsAfter(visit), {
      countedAmount: 'You cannot count "Theirs"',
    })

    for (const [path, method, message] of [
      [`${cash.id}/archive`, 'POST', 'You cannot change "Theirs". Its owner can let you manage it'],
      [`${old.id}/restore`, 'POST', 'You cannot change "Old". Its owner can let you manage it'],
      [`${old.id}`, 'DELETE', 'Only its owner can delete "Old"'],
    ]) {
      await visit(`/accounts/${path}`, {}, method)
      const { flash } = await accountsPage(visit)
      assert.equal(flash?.error, message)
    }

    await cash.refresh()
    await old.refresh()
    assert.deepEqual([cash.name, cash.openingBalance, cash.archivedAt], ['Theirs', 500, null])
    assert.isNotNull(old.archivedAt)
    assert.lengthOf(await Transaction.all(), 0)
  })

  test('shows errors on the fields of a new account', async ({ assert }) => {
    const { visit, person } = await signedIn()
    await account({ type: 'cash', name: 'Taken', userId: person.id })

    await visit('/accounts', { type: 'bank', name: '', openingBalance: '1.234' })
    assert.deepEqual(await errorsAfter(visit), {
      name: 'Enter the name',
      openingBalance: 'The amount can have at most 2 decimal places',
    })

    await visit('/accounts', { ...cardForm, amountOwed: '-1', creditLimit: '', dueDay: '32' })
    const errors = await errorsAfter(visit)
    assert.equal(errors.amountOwed, 'The amount cannot be negative')
    assert.equal(errors.creditLimit, 'Enter the credit limit')
    assert.equal(errors.dueDay, 'Enter a day from 1 to 31')

    await visit('/accounts', { ...bankForm, name: 'taken' })
    assert.deepEqual(await errorsAfter(visit), { name: 'Another account already has this name' })

    await visit('/accounts', { ...bankForm, type: 'loan' })
    assert.property(await errorsAfter(visit), 'type')
    assert.lengthOf(await Account.all(), 1)
  })

  test('changes an account but never its type', async ({ assert }) => {
    const { visit } = await signedIn()
    const bank = await account()

    await visit(
      `/accounts/${bank.id}`,
      { type: 'card', name: 'New name', openingBalance: '12' },
      'PUT'
    )

    await assertSaved(assert, visit, 'Saved "New name"')
    await bank.refresh()
    assert.deepEqual([bank.type, bank.name, bank.openingBalance], ['bank', 'New name', 1_200])
  })

  test('adds and changes an overpaid card, whose credit can be spent', async ({ assert }) => {
    const { visit } = await signedIn()
    const overpaid = { ...cardForm, openingSide: 'overpaid' }

    await visit('/accounts', { ...overpaid, amountOwed: '7' })

    await assertSaved(assert, visit, 'Added "Visa"')
    const { accounts, totals } = await accountsPage(visit)
    assert.deepEqual(accounts[0].card, { owed: 0, overpaid: 700, available: 50_700 })
    assert.equal(totals.cardsOwed, 0)

    const card = await Account.findByOrFail('name', 'Visa')
    await visit(`/accounts/${card.id}`, { ...overpaid, amountOwed: '' }, 'PUT')
    assert.deepEqual(await errorsAfter(visit), { amountOwed: 'Enter the amount, or 0' })

    await visit(`/accounts/${card.id}`, { ...overpaid, amountOwed: '8' }, 'PUT')
    await card.refresh()
    assert.equal(card.openingBalance, 800)

    await visit(`/accounts/${card.id}`, { ...cardForm, openingSide: 'owed' }, 'PUT')
    await card.refresh()
    assert.equal(card.openingBalance, -60_000)
  })

  test('shows errors on the fields of a changed account', async ({ assert }) => {
    const { visit } = await signedIn()
    await account({ name: 'Taken' })
    const bank = await account()

    await visit(`/accounts/${bank.id}`, { name: 'Taken', openingBalance: '0' }, 'PUT')

    assert.deepEqual(await errorsAfter(visit), { name: 'Another account already has this name' })
  })

  test('refuses to archive an account with a balance', async ({ assert }) => {
    const { visit } = await signedIn()
    const bank = await account({ openingBalance: 1 })

    await visit(`/accounts/${bank.id}/archive`, {})

    const { flash } = await accountsPage(visit)
    assert.equal(flash?.error, 'Move or spend the remaining balance first')
    await bank.refresh()
    assert.isNull(bank.archivedAt)
  })

  test('archives and restores an empty account', async ({ assert }) => {
    const { visit } = await signedIn()
    const bank = await account({ name: 'Old' })

    await visit(`/accounts/${bank.id}/archive`, {})
    await assertSaved(assert, visit, 'Archived "Old"')
    const { accounts } = await accountsPage(visit)
    assert.isTrue(accounts[0].archived)

    await visit(`/accounts/${bank.id}/restore`, {})
    await assertSaved(assert, visit, 'Restored "Old"')
    await bank.refresh()
    assert.isNull(bank.archivedAt)
  })

  test('says why an account cannot be restored', async ({ assert }) => {
    const { visit } = await signedIn()
    const bank = await account({ name: 'City' })
    await visit(`/accounts/${bank.id}/archive`, {})
    await account({ name: 'City' })

    await visit(`/accounts/${bank.id}/restore`, {})

    const { flash } = await accountsPage(visit)
    assert.include(flash?.error, 'another account now has this name')
    await bank.refresh()
    assert.isNotNull(bank.archivedAt)
  })

  test('deletes an unused account and refuses one with entries', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const unused = await account({ name: 'Unused' })
    const used = await account()
    await spend(used.id, 100, person)

    await visit(`/accounts/${unused.id}`, {}, 'DELETE')
    await assertSaved(assert, visit, 'Deleted "Unused"')
    assert.isNull(await Account.find(unused.id))

    await visit(`/accounts/${used.id}`, {}, 'DELETE')
    const { flash } = await accountsPage(visit)
    assert.equal(flash?.error, 'This account has entries, so it can only be archived')
    assert.isNotNull(await Account.find(used.id))
  })

  test('records a cash count that is {result}')
    .with([
      {
        result: 'short',
        counted: '60',
        type: 'expense',
        message: 'Recorded ৳40.00 as spending under Unrecorded cash',
      },
      {
        result: 'extra',
        counted: '1,250',
        type: 'income',
        message: 'Recorded ৳1,150.00 as income under Unrecorded cash',
      },
      {
        result: 'equal',
        counted: '100',
        type: undefined,
        message: 'The balance already matches. Nothing was recorded',
      },
    ])
    .run(async ({ assert }, { counted, type, message }) => {
      const { visit } = await signedIn()
      const cash = await account({ type: 'cash', openingBalance: 10_000 })

      await visit(`/accounts/${cash.id}/count`, { countedAmount: counted })

      await assertSaved(assert, visit, message)
      const entries = await Transaction.all()
      assert.deepEqual(
        entries.map((entry) => entry.type),
        type ? [type] : []
      )
      assert.equal(await balanceOf(cash.id), Number(counted.replace(',', '')) * 100)
    })

  test('refuses a bad cash count', async ({ assert }) => {
    const { visit } = await signedIn()
    const cash = await account({ type: 'cash' })
    const bank = await account()

    await visit(`/accounts/${cash.id}/count`, { countedAmount: '-1' })
    assert.deepEqual(await errorsAfter(visit), { countedAmount: 'The amount cannot be negative' })

    await visit(`/accounts/${bank.id}/count`, { countedAmount: '1' })
    assert.deepEqual(await errorsAfter(visit), {
      countedAmount: 'Only cash accounts can be counted',
    })
    assert.lengthOf(await Transaction.all(), 0)
  })

  test('answers 404 for {method} {path}')
    .with([
      { method: 'PUT', path: '999999' },
      { method: 'DELETE', path: '999999' },
      { method: 'DELETE', path: '99999999999' },
      { method: 'DELETE', path: 'abc' },
      { method: 'POST', path: '999999/archive' },
      { method: 'POST', path: '999999/restore' },
      { method: 'POST', path: '999999/count' },
    ])
    .run(async ({ assert }, { method, path }) => {
      const { visit } = await signedIn()

      const response = await visit(`/accounts/${path}`, { countedAmount: '1' }, method)

      assert.equal(response.status, 404)
    })
})

/** Of the whole page, with the session, the shared props and everything on it */
const MOST_QUERIES = 7

test.group('Accounts, the number of queries', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('needs no more of them for a household with more in it', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const add = async (name: string) => {
      const other = await createPerson({ fullName: name })
      const own = await account({ name, userId: person.id })
      await spend(own.id, 500, person)
      await giveAccess(own, other, { view: true })
      const fields = { ...cardFields, userId: other.id }
      await giveAccess(await account({ ...fields, name }), person, { view: true })
      await giveAccess(await account({ ...fields, name: `${name} 2` }), person, { spend: true })
      await account({ ...fields, name: `${name} 3` })
      await account({ name: `${name} old`, userId: person.id, archivedAt: DateTime.now() })
    }
    const count = async () => {
      let page = {} as Awaited<ReturnType<typeof accountsPage>>
      const queries = await queriesOf(async () => (page = await accountsPage(visit)))
      return { queries, page }
    }

    await add('First')
    const before = await count()
    for (const name of ['Second', 'Third']) await add(name)
    const { queries, page } = await count()

    // Each time two of their own and two of the other person. The private one is not there
    assert.lengthOf(page.accounts, 12)
    assert.equal(page.props.hiddenAccounts, 3)
    assert.equal(queries.length, before.queries.length)
    // Each is a trip to the database. Before raising this, see if one can go
    assert.isAtMost(queries.length, MOST_QUERIES, queries.join('\n@@'))
  })
})
