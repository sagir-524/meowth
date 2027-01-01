import { mock } from 'node:test'
import type User from '#models/user'
import type Account from '#models/account'
import Category from '#models/category'
import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { today } from '#utils/dates'
import testUtils from '@adonisjs/core/services/test_utils'
import { cardStatus, findBalance, listKnownBalances } from '#services/accounts/balance_service'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
  loanColumns,
  insertEntry,
} from '#tests/helpers/ledger'
import {
  countCash,
  createEntry,
  deleteEntry,
  updateEntry,
  type EntryInput,
} from '#services/ledger/ledger_service'
import { MAX_AMOUNT } from '#shared/money'
import { removePeople, memberFor } from '#tests/helpers/households'
import LedgerException from '#exceptions/ledger_exception'
import type { LedgerField } from '#exceptions/ledger_exception'

const DATE = '2026-01-31'

async function household() {
  const person = await createPerson()
  const other = await createPerson()

  return {
    person,
    other,
    bank: await createAccount({ openingBalance: 100_000 }),
    cash: await createAccount({ type: 'cash', userId: person.id, openingBalance: 10_000 }),
    otherCash: await createAccount({ type: 'cash', userId: other.id }),
    card: await createAccount({ ...cardFields, creditLimit: 50_000 }),
    food: await createCategory(),
    salary: await createCategory({ kind: 'income' }),
  }
}

type Household = Awaited<ReturnType<typeof household>>

const expense = (from: Account, category: Category, amount: number): EntryInput => ({
  type: 'expense',
  amount,
  date: DATE,
  note: null,
  fromAccountId: from.id,
  categoryId: category.id,
})

const income = (to: Account, category: Category, amount: number): EntryInput => ({
  type: 'income',
  amount,
  date: DATE,
  note: null,
  toAccountId: to.id,
  categoryId: category.id,
})

const transfer = (from: Account, to: Account, amount: number): EntryInput => ({
  type: 'transfer',
  amount,
  date: DATE,
  note: null,
  fromAccountId: from.id,
  toAccountId: to.id,
})

const balanceOf = async (account: Account) => (await findBalance(account.id))!.balance
const cardOf = async (account: Account) => (await findBalance(account.id))!.card
const archive = (row: Account | Category) => row.merge({ archivedAt: DateTime.now() }).save()
const loan = async (from: Account, person: User) =>
  insertEntry({
    type: 'loan',
    amount: 500,
    date: DATE,
    fromAccountId: from.id,
    createdBy: person.id,
    ...(await loanColumns(person)),
  })

async function totals() {
  const rows = await db.from('transactions').select('type').sum('amount as total').groupBy('type')
  const of = (type: string): number => rows.find((row) => row.type === type)?.total ?? 0

  return { income: of('income'), expense: of('expense') }
}

async function assertBalances(assert: Assert, home: Household, expected: Record<string, number>) {
  const { bank, cash, otherCash, card } = home

  assert.deepEqual(
    {
      bank: await balanceOf(bank),
      cash: await balanceOf(cash),
      otherCash: await balanceOf(otherCash),
      card: await balanceOf(card),
    },
    { bank: 100_000, cash: 10_000, otherCash: 0, card: 0, ...expected }
  )
}

async function assertRefused(
  assert: Assert,
  field: LedgerField,
  message: RegExp,
  write: () => Promise<unknown>
) {
  try {
    await write()
  } catch (error) {
    if (!(error instanceof LedgerException)) {
      throw error
    }
    assert.equal(error.field, field)
    assert.match(error.message, message)
    return
  }
  assert.fail(`Expected "${field}" to be refused`)
}

test.group('Ledger | cash and card table', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('buy with cash', async ({ assert }) => {
    const home = await household()
    await createEntry(expense(home.cash, home.food, 2_500), memberFor(home.person))

    await assertBalances(assert, home, { cash: 7_500 })
    assert.deepEqual(await totals(), { income: 0, expense: 2_500 })
  })

  test('withdraw from an ATM with a debit card', async ({ assert }) => {
    const home = await household()
    await createEntry(transfer(home.bank, home.cash, 20_000), memberFor(home.person))

    await assertBalances(assert, home, { bank: 80_000, cash: 30_000 })
    assert.deepEqual(await totals(), { income: 0, expense: 0 })
  })

  test('give cash to a family member', async ({ assert }) => {
    const home = await household()
    await createEntry(transfer(home.cash, home.otherCash, 4_000), memberFor(home.person))

    await assertBalances(assert, home, { cash: 6_000, otherCash: 4_000 })
    assert.deepEqual(await totals(), { income: 0, expense: 0 })
  })

  test('buy with a credit card', async ({ assert }) => {
    const home = await household()
    await createEntry(expense(home.card, home.food, 12_000), memberFor(home.person))

    await assertBalances(assert, home, { card: -12_000 })
    assert.deepEqual(await cardOf(home.card), { owed: 12_000, overpaid: 0, available: 38_000 })
    assert.deepEqual(await totals(), { income: 0, expense: 12_000 })
  })

  test('pay the card bill in part, then in full, then too much', async ({ assert }) => {
    const home = await household()
    await createEntry(expense(home.card, home.food, 12_000), memberFor(home.person))

    await createEntry(transfer(home.bank, home.card, 5_000), memberFor(home.person))
    await assertBalances(assert, home, { bank: 95_000, card: -7_000 })
    assert.deepEqual(await cardOf(home.card), { owed: 7_000, overpaid: 0, available: 43_000 })

    await createEntry(transfer(home.bank, home.card, 7_000), memberFor(home.person))
    await assertBalances(assert, home, { bank: 88_000, card: 0 })
    assert.deepEqual(await cardOf(home.card), { owed: 0, overpaid: 0, available: 50_000 })

    await createEntry(transfer(home.bank, home.card, 1_000), memberFor(home.person))
    await assertBalances(assert, home, { bank: 87_000, card: 1_000 })
    assert.deepEqual(await cardOf(home.card), { owed: 0, overpaid: 1_000, available: 51_000 })

    // The purchase, once
    assert.deepEqual(await totals(), { income: 0, expense: 12_000 })
  })

  test('withdraw cash on a credit card', async ({ assert }) => {
    const home = await household()
    await createEntry(transfer(home.card, home.cash, 3_000), memberFor(home.person))

    await assertBalances(assert, home, { card: -3_000, cash: 13_000 })
    assert.deepEqual(await totals(), { income: 0, expense: 0 })
  })

  test('pay fees or interest under Bank charges', async ({ assert }) => {
    const home = await household()
    const charges = await Category.findByOrFail('systemKey', 'bank_charges')
    await createEntry(expense(home.bank, charges, 150), memberFor(home.person))
    await createEntry(expense(home.card, charges, 600), memberFor(home.person))

    await assertBalances(assert, home, { bank: 99_850, card: -600 })
    assert.deepEqual(await totals(), { income: 0, expense: 750 })
  })

  test('receive income', async ({ assert }) => {
    const home = await household()
    await createEntry(income(home.bank, home.salary, 60_000), memberFor(home.person))

    await assertBalances(assert, home, { bank: 160_000 })
    assert.deepEqual(await totals(), { income: 60_000, expense: 0 })
  })
})

test.group('Ledger | balances', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('a card can start with debt and go over its limit', async ({ assert }) => {
    const home = await household()
    const card = await createAccount({
      ...cardFields,
      creditLimit: 50_000,
      openingBalance: -45_000,
    })
    assert.deepEqual(await cardOf(card), { owed: 45_000, overpaid: 0, available: 5_000 })

    await createEntry(expense(card, home.food, 8_000), memberFor(home.person))
    assert.equal(await balanceOf(card), -53_000)
    assert.deepEqual(await cardOf(card), { owed: 53_000, overpaid: 0, available: -3_000 })
  })

  test('card figures never contain negative zero', ({ assert }) => {
    assert.deepEqual(cardStatus(0, 0), { owed: 0, overpaid: 0, available: 0 })
    assert.isFalse(Object.values(cardStatus(0, 0)).some((value) => Object.is(value, -0)))
  })

  test('lists all accounts in one query, archived ones too', async ({ assert }) => {
    const { bank, cash, otherCash, card, food, person } = await household()
    await createEntry(transfer(bank, cash, 1_000), memberFor(person))
    await createEntry(expense(cash, food, 300), memberFor(person))
    // Loans move money as well
    await loan(bank, person)
    await archive(bank)

    const queries: string[] = []
    const client = db.connection()
    const listener = (query: { sql: string }) => queries.push(query.sql)
    client.getReadClient().on('query', listener)
    const all = await listKnownBalances(memberFor(person))
    client.getReadClient().off('query', listener)
    assert.lengthOf(queries, 1)

    const active = all.filter(({ account }) => !account.archivedAt)
    const pairs = (rows: typeof all) => rows.map(({ account, balance }) => [account.id, balance])
    // Not the cash of the other person, which is private
    assert.notInclude(
      all.map(({ account }) => account.id),
      otherCash.id
    )
    assert.sameDeepMembers(pairs(active), [
      [cash.id, 10_700],
      [card.id, 0],
    ])
    assert.deepEqual(
      active.map((row) => row.card !== null),
      active.map((row) => row.account.type === 'card')
    )
    assert.sameDeepMembers(pairs(all), [[bank.id, 98_500], ...pairs(active)])
    assert.equal(await balanceOf(bank), 98_500)
    assert.isNull(await findBalance(0))
  })
})

test.group('Ledger | entries', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.teardown(() => mock.timers.reset())

  test('refuses a bad amount', async ({ assert }) => {
    const { cash, food, person } = await household()

    for (const amount of [0, -1, 10.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await assertRefused(assert, 'amount', /greater than zero/, () =>
        createEntry(expense(cash, food, amount), memberFor(person))
      )
    }
    await assertRefused(assert, 'amount', /too large/, () =>
      createEntry(expense(cash, food, MAX_AMOUNT + 1), memberFor(person))
    )
    await createEntry(expense(cash, food, MAX_AMOUNT), memberFor(person))
    assert.equal(await balanceOf(cash), 10_000 - MAX_AMOUNT)
  })

  test('refuses an invalid date, and one after today in Bangladesh', async ({ assert }) => {
    const { cash, food, person } = await household()
    const on = (date: string) =>
      createEntry({ ...expense(cash, food, 100), date }, memberFor(person))

    for (const date of ['', '2026-02-30', '31-01-2026', '2026-01-31T00:00:00Z']) {
      await assertRefused(assert, 'date', /valid date/, () => on(date))
    }

    // Already 1 April in Dhaka
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-31T18:30:00Z') })
    await on('2026-04-01')
    await assertRefused(assert, 'date', /future/, () => on('2026-04-02'))
  })

  test('refuses unknown accounts, categories and types', async ({ assert }) => {
    const { bank, cash, food, person } = await household()

    for (const id of [0, -1, 1.5, 2_147_483_647, 2_147_483_648, undefined as any]) {
      const refused = (field: LedgerField, input: EntryInput) =>
        assertRefused(assert, field, /does not exist/, () => createEntry(input, memberFor(person)))

      await refused('fromAccountId', {
        ...expense(cash, food, 1),
        fromAccountId: id,
      } as EntryInput)
      await refused('toAccountId', { ...transfer(bank, cash, 1), toAccountId: id } as EntryInput)
      await refused('categoryId', { ...expense(cash, food, 1), categoryId: id } as EntryInput)
    }
    await assertRefused(assert, 'type', /income, expense or transfer/, () =>
      createEntry({ ...expense(cash, food, 1), type: 'loan' } as any, memberFor(person))
    )
  })

  test('refuses a category of the other kind', async ({ assert }) => {
    const { cash, food, salary, person } = await household()

    await assertRefused(assert, 'categoryId', /not an expense category/, () =>
      createEntry(expense(cash, salary, 1), memberFor(person))
    )
    await assertRefused(assert, 'categoryId', /not an income category/, () =>
      createEntry(income(cash, food, 1), memberFor(person))
    )
  })

  test('refuses a transfer to the same account', async ({ assert }) => {
    const { bank, person } = await household()

    await assertRefused(assert, 'toAccountId', /two different accounts/, () =>
      createEntry(transfer(bank, bank, 1), memberFor(person))
    )
  })

  test('refuses archived accounts and categories on new entries', async ({ assert }) => {
    const { bank, cash, food, person } = await household()
    const oldFood = await createCategory()
    await archive(bank)
    await archive(oldFood)

    const refused = (field: LedgerField, input: EntryInput) =>
      assertRefused(assert, field, /is archived/, () => createEntry(input, memberFor(person)))
    await refused('fromAccountId', expense(bank, food, 1))
    await refused('fromAccountId', transfer(bank, cash, 1))
    await refused('toAccountId', transfer(cash, bank, 1))
    await refused('categoryId', expense(cash, oldFood, 1))
    assert.deepEqual(await totals(), { income: 0, expense: 0 })
  })

  test('an entry can keep, but not move to, something archived', async ({ assert }) => {
    const { bank, cash, food, person } = await household()
    const oldFood = await createCategory()
    const oldBank = await createAccount()
    const entry = await createEntry(expense(bank, food, 1_000), memberFor(person))
    await archive(bank)
    await archive(food)
    await archive(oldFood)
    await archive(oldBank)

    await updateEntry(entry.id, expense(bank, food, 1_500), memberFor(person))
    assert.equal(await balanceOf(bank), 98_500)

    await assertRefused(assert, 'fromAccountId', /is archived/, () =>
      updateEntry(entry.id, expense(oldBank, food, 1_500), memberFor(person))
    )
    await assertRefused(assert, 'categoryId', /is archived/, () =>
      updateEntry(entry.id, expense(bank, oldFood, 1_500), memberFor(person))
    )

    // Once moved away, there is no way back
    const open = await createCategory()
    await updateEntry(entry.id, expense(cash, open, 1_500), memberFor(person))
    await assertRefused(assert, 'fromAccountId', /is archived/, () =>
      updateEntry(entry.id, expense(bank, open, 1_500), memberFor(person))
    )
    await assertRefused(assert, 'categoryId', /is archived/, () =>
      updateEntry(entry.id, expense(cash, food, 1_500), memberFor(person))
    )
  })

  test('an entry on an archived account can be deleted', async ({ assert }) => {
    const { bank, food, person } = await household()
    const entry = await createEntry(expense(bank, food, 1_000), memberFor(person))
    await archive(bank)

    await deleteEntry(entry.id, memberFor(person))
    assert.equal(await balanceOf(bank), 100_000)
  })

  test('edits check the same rules and leave the entry alone', async ({ assert }) => {
    const { cash, food, salary, person } = await household()
    const { id } = await createEntry(expense(cash, food, 1_000), memberFor(person))

    await assertRefused(assert, 'amount', /greater/, () =>
      updateEntry(id, expense(cash, food, 0), memberFor(person))
    )
    await assertRefused(assert, 'date', /valid date/, () =>
      updateEntry(id, { ...expense(cash, food, 1), date: 'soon' }, memberFor(person))
    )
    await assertRefused(assert, 'categoryId', /not an expense/, () =>
      updateEntry(id, expense(cash, salary, 1), memberFor(person))
    )
    await assertRefused(assert, 'toAccountId', /two different/, () =>
      updateEntry(id, transfer(cash, cash, 1), memberFor(person))
    )
    assert.equal(await balanceOf(cash), 9_000)
  })

  test('changes the type and clears what it no longer uses', async ({ assert }) => {
    const home = await household()
    const { bank, cash, food, salary, person } = home
    const { id } = await createEntry(expense(cash, food, 1_000), memberFor(person))
    const columns = async () => {
      const row = await Transaction.findOrFail(id)
      return [row.type, row.fromAccountId, row.toAccountId, row.categoryId]
    }

    await updateEntry(id, transfer(bank, cash, 2_000), memberFor(home.person))
    assert.deepEqual(await columns(), ['transfer', bank.id, cash.id, null])
    await assertBalances(assert, home, { bank: 98_000, cash: 12_000 })
    assert.deepEqual(await totals(), { income: 0, expense: 0 })

    await updateEntry(id, income(cash, salary, 3_000), memberFor(home.person))
    assert.deepEqual(await columns(), ['income', null, cash.id, salary.id])
    await assertBalances(assert, home, { cash: 13_000 })
    assert.deepEqual(await totals(), { income: 3_000, expense: 0 })

    await updateEntry(id, expense(bank, food, 4_000), memberFor(home.person))
    assert.deepEqual(await columns(), ['expense', bank.id, null, food.id])
    await assertBalances(assert, home, { bank: 96_000 })
    assert.deepEqual(await totals(), { income: 0, expense: 4_000 })
  })

  test('keeps who created an entry, and tidies the note', async ({ assert }) => {
    const { cash, food, person, other } = await household()
    const { id } = await createEntry(
      { ...expense(cash, food, 1), note: '  Rice ' },
      memberFor(person)
    )
    const created = await Transaction.findOrFail(id)
    assert.equal(created.note, 'Rice')

    // Even when a caller passes it along
    const input = { ...expense(cash, food, 2), note: '  ', createdBy: other.id }
    await updateEntry(id, input, memberFor(person))
    const entry = await Transaction.findOrFail(id)
    assert.equal(entry.createdBy, person.id)
    assert.equal(entry.amount, 2)
    assert.isNull(entry.note)
  })

  test('refuses to change or delete loan and missing entries', async ({ assert }) => {
    const { cash, food, person } = await household()
    const { id } = await loan(cash, person)

    await assertRefused(assert, 'entry', /belongs to a loan/, () =>
      updateEntry(id, expense(cash, food, 1), memberFor(person))
    )
    await assertRefused(assert, 'entry', /belongs to a loan/, () =>
      deleteEntry(id, memberFor(person))
    )
    for (const missing of [0, 2_147_483_648]) {
      await assertRefused(assert, 'entry', /no longer exists/, () =>
        updateEntry(missing, expense(cash, food, 1), memberFor(person))
      )
      await assertRefused(assert, 'entry', /no longer exists/, () =>
        deleteEntry(missing, memberFor(person))
      )
    }
    assert.equal(await balanceOf(cash), 9_500)
  })

  test('deleting returns the attachments that went with the entry', async ({ assert }) => {
    const { cash, food, person } = await household()
    const { id } = await createEntry(expense(cash, food, 1_000), memberFor(person))
    await Attachment.create({
      transactionId: id,
      originalName: 'receipt.jpg',
      mimeType: 'image/jpeg',
      size: 1,
      storagePath: 'a/receipt.jpg',
      uploadedBy: person.id,
    })

    const deleted = await deleteEntry(id, memberFor(person))

    assert.deepEqual(
      deleted.attachments.map(({ storagePath }) => storagePath),
      ['a/receipt.jpg']
    )
    assert.isNull(await Transaction.find(id))
    assert.isNull(await Attachment.findBy('transactionId', id))
    assert.equal(await balanceOf(cash), 10_000)
  })

  test('is undone with the transaction it was part of', async ({ assert }) => {
    const { cash, bank, food, person } = await household()
    const kept = await createEntry(expense(cash, food, 1_000), memberFor(person))
    const removed = await createEntry(expense(cash, food, 2_000), memberFor(person))

    const client = await db.transaction()
    const created = await createEntry(expense(bank, food, 500), memberFor(person), { client })
    await updateEntry(kept.id, expense(cash, food, 9_000), memberFor(person), { client })
    await deleteEntry(removed.id, memberFor(person), { client })
    // A refusal does not end the transaction around it
    await assertRefused(assert, 'categoryId', /does not exist/, () =>
      createEntry({ ...expense(cash, food, 1), categoryId: 0 } as EntryInput, memberFor(person), {
        client,
      })
    )
    const { expected } = await countCash(
      { accountId: cash.id, countedAmount: 0 },
      memberFor(person),
      {
        client,
      }
    )
    assert.equal(expected, 1_000)
    assert.equal((await findBalance(bank.id, { client }))!.balance, 99_500)
    // The entry still belongs to the transaction, for adding attachments
    assert.strictEqual(created.$trx, client)
    await client.rollback()

    assert.isNull(await Transaction.find(created.id))
    assert.equal(await balanceOf(cash), 7_000)
    assert.equal(await balanceOf(bank), 100_000)
  })
})

test.group('Ledger | cash count', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('records {kind} when the cash is {title}')
    .with([
      { title: 'short', counted: 9_250, difference: -750, kind: 'expense' as const },
      { title: 'extra', counted: 10_400, difference: 400, kind: 'income' as const },
      { title: 'gone', counted: 0, difference: -10_000, kind: 'expense' as const },
    ])
    .run(async ({ assert }, { counted, difference, kind }) => {
      const { cash, person } = await household()
      const count = () =>
        countCash({ accountId: cash.id, countedAmount: counted }, memberFor(person))

      const result = await count()
      assert.equal(result.expected, 10_000)
      assert.equal(result.difference, difference)

      const entry = await Transaction.findOrFail(result.entry!.id)
      await entry.load('category')
      assert.equal(entry.type, kind)
      assert.equal(entry.category.systemKey, `unrecorded_cash_${kind}`)
      assert.equal(entry.amount, Math.abs(difference))
      assert.equal(entry.date, today())
      assert.equal(entry.createdBy, person.id)
      assert.equal(await balanceOf(cash), counted)
      assert.deepEqual(await totals(), { income: 0, expense: 0, [kind]: Math.abs(difference) })

      // Counting again finds nothing to record
      assert.deepEqual(await count(), { expected: counted, difference: 0, entry: null })
      assert.equal(await balanceOf(cash), counted)
    })

  test('records nothing when the cash is right', async ({ assert }) => {
    const { cash, person } = await household()

    assert.deepEqual(
      await countCash({ accountId: cash.id, countedAmount: 10_000 }, memberFor(person)),
      {
        expected: 10_000,
        difference: 0,
        entry: null,
      }
    )
    assert.deepEqual(await totals(), { income: 0, expense: 0 })
  })

  test('corrects a balance that was below zero', async ({ assert }) => {
    const { otherCash, food, person } = await household()
    await giveAccess(otherCash, person, { spend: true })
    await createEntry(expense(otherCash, food, 700), memberFor(person))

    const { expected, difference } = await countCash(
      { accountId: otherCash.id, countedAmount: 0 },
      { ...memberFor(person), id: otherCash.userId }
    )
    assert.deepEqual([expected, difference], [-700, 700])
    assert.equal(await balanceOf(otherCash), 0)
  })

  test('refuses bad amounts and accounts', async ({ assert }) => {
    const { bank, card, cash, otherCash, person } = await household()
    const wallet = await createAccount({ type: 'wallet', userId: person.id })
    const count = (accountId: number, countedAmount: number) => () =>
      countCash({ accountId, countedAmount }, memberFor(person))

    for (const amount of [-1, 0.5, Number.NaN]) {
      await assertRefused(assert, 'countedAmount', /zero or more/, count(cash.id, amount))
    }
    await assertRefused(assert, 'countedAmount', /too large/, count(cash.id, MAX_AMOUNT + 1))
    for (const { id } of [bank, card, wallet]) {
      await assertRefused(assert, 'accountId', /Only cash/, count(id, 1))
    }
    await assertRefused(assert, 'accountId', /does not exist/, count(0, 1))
    await assertRefused(assert, 'accountId', /does not exist/, count(otherCash.id, 1))
    await giveAccess(otherCash, person, { spend: true })
    await assertRefused(assert, 'accountId', /You cannot count/, count(otherCash.id, 1))
    await archive(cash)
    await assertRefused(assert, 'accountId', /is archived/, count(cash.id, 1))
  })
})

/**
 * These need rows that other connections can see, so there is no transaction
 * around them and they delete their own rows.
 */
test.group('Ledger | cash count while others save', (group) => {
  let home: Household
  let entry: Transaction

  group.each.setup(async () => {
    home = await household()
    entry = await createEntry(expense(home.cash, home.food, 1_000), memberFor(home.person))

    return async () => {
      const { person, other, bank, cash, otherCash, card, food, salary } = home
      const people = [person.id, other.id]
      await db.from('transactions').whereIn('created_by', people).delete()
      await db.from('loans').whereIn('created_by', people).delete()
      await db.from('accounts').whereIn('id', [bank.id, cash.id, otherCash.id, card.id]).delete()
      await db.from('categories').whereIn('id', [food.id, salary.id]).delete()
      await removePeople(...people)
    }
  })

  /**
   * True once the work waits for a lock, false if it finishes without waiting
   */
  async function waitsForLock(work: Promise<unknown>) {
    let finished = false
    const finish = () => (finished = true)
    work.then(finish, finish)

    while (!finished) {
      const { rows } = await db.rawQuery(
        `select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`
      )
      if (rows.length > 0) {
        return true
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return false
  }

  type Write = (options: {
    client?: Awaited<ReturnType<typeof db.transaction>>
  }) => Promise<unknown>

  const writes: { title: string; expected: number; write: Write }[] = [
    {
      title: 'a new entry',
      expected: 8_700,
      write: (options) =>
        createEntry(expense(home.cash, home.food, 300), memberFor(home.person), options),
    },
    {
      title: 'a new amount',
      expected: 9_800,
      write: (options) =>
        updateEntry(entry.id, expense(home.cash, home.food, 200), memberFor(home.person), options),
    },
    {
      title: 'an entry moved to another account',
      expected: 10_000,
      write: (options) =>
        updateEntry(
          entry.id,
          expense(home.bank, home.food, 1_000),
          memberFor(home.person),
          options
        ),
    },
    {
      title: 'a deleted entry',
      expected: 10_000,
      write: (options) => deleteEntry(entry.id, memberFor(home.person), options),
    },
    {
      title: 'an insert that skips the service',
      expected: 8_500,
      write: async ({ client }) =>
        insertEntry(
          {
            type: 'loan',
            amount: 500,
            date: DATE,
            fromAccountId: home.cash.id,
            createdBy: home.person.id,
            ...(await loanColumns(home.person, { client })),
          },
          { client }
        ),
    },
  ]

  test('a count waits for {title}')
    .with(writes)
    .run(async ({ assert }, { write, expected }) => {
      const client = await db.transaction()
      await write({ client })

      const count = countCash(
        { accountId: home.cash.id, countedAmount: 5_000 },
        memberFor(home.person)
      )
      const waited = await waitsForLock(count)
      await client.commit()

      const counted = await count
      assert.equal(counted.expected, expected)
      assert.isTrue(waited)
      assert.equal(await balanceOf(home.cash), 5_000)
    })

  test('{title} waits for a count')
    .with(writes)
    .run(async ({ assert }, { write, expected }) => {
      const client = await db.transaction()
      const counted = await countCash(
        { accountId: home.cash.id, countedAmount: 5_000 },
        memberFor(home.person),
        { client }
      )

      const saved = write({})
      const waited = await waitsForLock(saved)
      await client.commit()
      await saved

      assert.isTrue(waited)
      assert.equal(counted.expected, 9_000)
      // The count's correction stays, and the write is applied on top of it
      assert.equal(await balanceOf(home.cash), 5_000 + expected - 9_000)
    })

  test('two counts at once record the difference once', async ({ assert }) => {
    const count = () =>
      countCash({ accountId: home.cash.id, countedAmount: 5_000 }, memberFor(home.person))
    const results = await Promise.all([count(), count()])

    assert.sameMembers(
      results.map(({ difference }) => difference),
      [-4_000, 0]
    )
    assert.equal(await balanceOf(home.cash), 5_000)
  })

  test('transfers in both directions and a count do not deadlock', async ({ assert }) => {
    const { bank, cash, person } = home
    const entries = await Promise.all(
      [transfer(bank, cash, 100), transfer(cash, bank, 100)].map((input) =>
        createEntry(input, memberFor(person))
      )
    )
    await Promise.all([
      updateEntry(entries[0].id, transfer(cash, bank, 100), memberFor(home.person)),
      updateEntry(entries[1].id, transfer(bank, cash, 100), memberFor(home.person)),
      countCash({ accountId: cash.id, countedAmount: 9_000 }, memberFor(person)),
    ])

    assert.equal(await balanceOf(bank), 100_000)
  })
})
