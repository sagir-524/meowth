import User from '#models/user'
import Account from '#models/account'
import Category from '#models/category'
import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'

/**
 * Runs in a savepoint, because a failed statement would otherwise end the
 * transaction around the test.
 */
async function assertRefused(assert: Assert, constraint: string, write: () => Promise<unknown>) {
  const savepoint = await db.transaction()
  try {
    await write()
  } catch (error) {
    const { constraint: refusedBy, message } = error as Error & { constraint?: string }
    assert.equal(refusedBy, constraint, message)
    return
  } finally {
    await savepoint.rollback()
  }
  assert.fail(`Expected "${constraint}" to refuse this`)
}

const card = { type: 'card', creditLimit: 5_000_000, statementDay: 1, dueDay: 31 } as const

let names = 0
const account = (fields: Partial<Account> = {}) =>
  Account.create({ name: `Account ${++names}`, type: 'bank', ...fields })
const category = (fields: Partial<Category> = {}) =>
  Category.create({ name: `Category ${++names}`, kind: 'expense', ...fields })
const user = () =>
  User.create({ fullName: 'Ledger', email: `ledger${++names}@example.com`, password: 'password' })

async function ledger() {
  const [person, bank, cash, expense, income] = [
    await user(),
    await account(),
    await account({ type: 'cash' }),
    await category(),
    await category({ kind: 'income' }),
  ]
  const entry = (fields: Partial<Transaction>) =>
    Transaction.create({ amount: 100, date: '2026-01-31', createdBy: person.id, ...fields })

  return {
    person,
    entry,
    from: { fromAccountId: bank.id },
    to: { toAccountId: cash.id },
    bank,
    cash,
    expense,
    income,
  }
}

test.group('Accounts table', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('accepts every type, with debt on a card', async ({ assert }) => {
    const person = await user()
    await account({ type: 'bank' })
    await account({ type: 'wallet' })
    await account({ type: 'cash' })
    const cash = await account({ type: 'cash', userId: person.id })
    const visa = await account({ ...card, creditLimit: 0, openingBalance: -123_456 })

    await visa.refresh()
    assert.strictEqual(visa.openingBalance, -123_456)
    assert.strictEqual(visa.creditLimit, 0)
    await cash.refresh()
    assert.strictEqual(cash.openingBalance, 0)
    await cash.load('user')
    assert.equal(cash.user.id, person.id)
  })

  test('refuses an unknown type', async ({ assert }) => {
    await assertRefused(assert, 'accounts_type_check', () => account({ type: 'loan' as any }))
  })

  test('refuses an owner on a {type} account')
    .with([{ type: 'bank' as const }, { type: 'wallet' as const }, card])
    .run(async ({ assert }, fields) => {
      const { id } = await user()
      await assertRefused(assert, 'accounts_owner_check', () => account({ ...fields, userId: id }))
    })

  test('refuses card fields that are missing or on another type', async ({ assert }) => {
    for (const fields of [
      { ...card, creditLimit: null },
      { ...card, statementDay: null },
      { ...card, dueDay: null },
      { type: 'card' as const },
      { ...card, type: 'bank' as const },
      { type: 'cash' as const, creditLimit: 0 },
      { type: 'wallet' as const, dueDay: 5 },
    ]) {
      await assertRefused(assert, 'accounts_card_fields_check', () => account(fields))
    }
  })

  test('refuses a negative credit limit and impossible days', async ({ assert }) => {
    const refused = (constraint: string, fields: Partial<Account>) =>
      assertRefused(assert, constraint, () => account({ ...card, ...fields }))

    await refused('accounts_credit_limit_check', { creditLimit: -1 })
    await refused('accounts_statement_day_check', { statementDay: 0 })
    await refused('accounts_statement_day_check', { statementDay: 32 })
    await refused('accounts_due_day_check', { dueDay: 0 })
    await refused('accounts_due_day_check', { dueDay: 32 })
  })

  test('allows one active cash account per person', async ({ assert }) => {
    const { id: userId } = await user()
    const { id: otherId } = await user()
    const first = await account({ type: 'cash', userId })
    await account({ type: 'cash', userId: otherId })

    await assertRefused(assert, 'accounts_active_cash_owner_unique', () =>
      account({ type: 'cash', userId })
    )

    await first.merge({ archivedAt: DateTime.now() }).save()
    await account({ type: 'cash', userId })
  })

  test('keeps active names unique in any case', async ({ assert }) => {
    const first = await account({ name: 'City Bank' })

    await assertRefused(assert, 'accounts_active_name_unique', () =>
      account({ name: 'CITY bank', type: 'wallet' })
    )

    await first.merge({ archivedAt: DateTime.now() }).save()
    await account({ name: 'CITY bank' })
  })
})

test.group('Categories table', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('has the built-in categories', async ({ assert }) => {
    const rows = await Category.query().whereNotNull('system_key').orderBy('id')

    assert.deepEqual(
      rows.map(({ systemKey, name, kind, parentId }) => [systemKey, name, kind, parentId]),
      [
        ['bank_charges', 'Bank charges', 'expense', null],
        ['unrecorded_cash_expense', 'Unrecorded cash', 'expense', null],
        ['unrecorded_cash_income', 'Unrecorded cash', 'income', null],
      ]
    )
    await assertRefused(assert, 'categories_system_key_unique', () =>
      category({ systemKey: 'bank_charges' })
    )
  })

  test('accepts a parent of the same kind only', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })

    await groceries.load('parent')
    await food.load('children')
    assert.equal(groceries.parent.id, food.id)
    assert.deepEqual(
      food.children.map(({ id }) => id),
      [groceries.id]
    )

    const constraint = 'categories_parent_id_kind_foreign'
    await assertRefused(assert, constraint, () => category({ kind: 'income', parentId: food.id }))
    await assertRefused(assert, constraint, () => category({ parentId: 0 }))
    // Neither side can change kind afterwards, and a parent cannot be deleted
    for (const { id } of [food, groceries]) {
      await assertRefused(assert, constraint, () =>
        Category.query().where('id', id).update({ kind: 'income' })
      )
    }
    await assertRefused(assert, constraint, () => food.delete())
  })

  test('refuses an unknown kind and a category inside itself', async ({ assert }) => {
    await assertRefused(assert, 'categories_kind_check', () => category({ kind: 'loan' as any }))

    const { id } = await category()
    await assertRefused(assert, 'categories_parent_check', () =>
      Category.query().where('id', id).update({ parent_id: id })
    )
  })

  test('keeps active names unique among siblings in any case', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const travel = await category({ name: 'Travel' })
    const other = await category({ name: 'Other', parentId: food.id })

    const constraint = 'categories_active_name_unique'
    await assertRefused(assert, constraint, () => category({ name: 'FOOD' }))
    await assertRefused(assert, constraint, () => category({ name: 'other', parentId: food.id }))

    await category({ name: 'Food', kind: 'income' })
    await category({ name: 'Other' })
    await category({ name: 'Other', parentId: travel.id })
    await other.merge({ archivedAt: DateTime.now() }).save()
    await category({ name: 'other', parentId: food.id })
  })
})

test.group('Transactions table', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('accepts every valid shape', async ({ assert }) => {
    const { entry, from, to, bank, expense, income, person } = await ledger()

    const spent = await entry({ type: 'expense', ...from, categoryId: expense.id, note: 'Rice' })
    await entry({ type: 'income', ...to, categoryId: income.id })
    await entry({ type: 'transfer', ...from, ...to })
    await entry({ type: 'loan', ...from })
    await entry({ type: 'loan', ...to })

    await spent.load((loader) => loader.load('fromAccount').load('category').load('creator'))
    assert.equal(spent.fromAccount.id, bank.id)
    assert.equal(spent.category.id, expense.id)
    assert.equal(spent.creator.id, person.id)
    await bank.load((loader) => loader.load('outgoing').load('incoming'))
    assert.lengthOf(bank.outgoing, 3)
    assert.lengthOf(bank.incoming, 0)
  })

  test('refuses every invalid shape', async ({ assert }) => {
    const { entry, from, to, expense, income } = await ledger()
    const spending = { categoryId: expense.id }
    const earning = { categoryId: income.id }

    for (const fields of [
      { type: 'expense', ...from },
      { type: 'expense', ...spending },
      { type: 'expense', ...to, ...spending },
      { type: 'expense', ...from, ...to, ...spending },
      { type: 'income', ...to },
      { type: 'income', ...earning },
      { type: 'income', ...from, ...earning },
      { type: 'income', ...from, ...to, ...earning },
      { type: 'transfer' },
      { type: 'transfer', ...from },
      { type: 'transfer', ...to },
      { type: 'transfer', ...from, toAccountId: from.fromAccountId },
      { type: 'transfer', ...from, ...to, ...spending },
      { type: 'loan' },
      { type: 'loan', ...from, ...to },
      { type: 'loan', ...from, ...spending },
      { type: 'gift', ...from },
    ] as Partial<Transaction>[]) {
      await assertRefused(assert, 'transactions_shape_check', () => entry(fields))
    }
  })

  test('refuses an amount of zero or less, or part of a paisa', async ({ assert }) => {
    const { entry, from } = await ledger()

    for (const amount of [0, -1]) {
      await assertRefused(assert, 'transactions_amount_check', () =>
        entry({ type: 'loan', ...from, amount })
      )
    }
    await assert.rejects(
      () => db.transaction(() => entry({ type: 'loan', ...from, amount: 10.5 })),
      /invalid input syntax for type bigint/
    )
  })

  test('refuses a category of the other kind', async ({ assert }) => {
    const { entry, from, to, expense, income } = await ledger()
    const constraint = 'transactions_category_id_type_foreign'

    await assertRefused(assert, constraint, () =>
      entry({ type: 'expense', ...from, categoryId: income.id })
    )
    await assertRefused(assert, constraint, () =>
      entry({ type: 'income', ...to, categoryId: expense.id })
    )

    await entry({ type: 'expense', ...from, categoryId: expense.id })
    await assertRefused(assert, constraint, () => expense.merge({ kind: 'income' }).save())
  })

  test('keeps accounts, categories and people that have entries', async ({ assert }) => {
    const { entry, from, to, bank, cash, expense, person } = await ledger()
    await entry({ type: 'expense', ...from, categoryId: expense.id })
    await entry({ type: 'loan', ...to })

    const refused = (constraint: string, row: Account | Category | User) =>
      assertRefused(assert, constraint, () => row.delete())
    await refused('transactions_from_account_id_foreign', bank)
    await refused('transactions_to_account_id_foreign', cash)
    await refused('transactions_category_id_type_foreign', expense)
    await refused('transactions_created_by_foreign', person)
  })
})

test.group('Attachments table', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('belong to an entry and go with it', async ({ assert }) => {
    const { entry, from, person } = await ledger()
    const transaction = await entry({ type: 'loan', ...from })
    const file = (fields: Partial<Attachment> = {}) =>
      Attachment.create({
        transactionId: transaction.id,
        originalName: 'receipt.jpg',
        mimeType: 'image/jpeg',
        size: 1024,
        storagePath: 'a/receipt.jpg',
        uploadedBy: person.id,
        ...fields,
      })
    const attachment = await file()

    await attachment.load((loader) => loader.load('transaction').load('uploader'))
    assert.equal(attachment.transaction.id, transaction.id)
    assert.equal(attachment.uploader.id, person.id)

    await assertRefused(assert, 'attachments_storage_path_unique', () => file())
    await assertRefused(assert, 'attachments_size_check', () =>
      file({ storagePath: 'b', size: -1 })
    )
    await assertRefused(assert, 'attachments_transaction_id_foreign', () =>
      file({ storagePath: 'c', transactionId: 0 })
    )

    await transaction.delete()
    assert.isNull(await Attachment.find(attachment.id))
  })
})
