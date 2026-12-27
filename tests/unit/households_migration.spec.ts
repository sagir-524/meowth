import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import type { PostgreConfig } from '@adonisjs/lucid/types/database'
import databaseConfig from '#config/database'

/**
 * Runs the real migrations in a PostgreSQL schema of its own inside the test
 * database, over a connection that sees no other. The suite's tables stay as
 * they are.
 */
const SCHEMA = 'migration_test'

/** The first migration about households. It and all later ones are rolled back first. */
const FIRST = 'database/migrations/1798502400000_create_households_table'

/** The one that gives each household its own categories */
const CATEGORIES = 'database/migrations/1798502400003_add_household_to_categories'

test.group('Households migration', (group) => {
  group.each.timeout(30_000)

  group.each.setup(async () => {
    await db.rawQuery(`drop schema if exists ${SCHEMA} cascade`)
    await db.rawQuery(`create schema ${SCHEMA}`)
    const config = databaseConfig.connections.pg as PostgreConfig
    db.manager.add(SCHEMA, { ...config, searchPath: [SCHEMA] })

    return async () => {
      await db.manager.release(SCHEMA)
      await db.rawQuery(`drop schema ${SCHEMA} cascade`)
    }
  })

  const rows = (table: string) => db.connection(SCHEMA).from(table).select('*').orderBy('id')

  async function migrate(direction: 'up' | 'down', step?: number) {
    const runner = new MigrationRunner(db, app, { direction, step, connectionName: SCHEMA })
    await runner.run()
    if (runner.error) throw runner.error
  }

  /** Rolls back this migration and all later ones */
  async function rollBackFrom(first: string) {
    const done = await rows('adonis_schema')
    await migrate('down', done.filter(({ name }) => name >= first).length)
  }

  /** Back to how the app was before households */
  async function rollBack() {
    await rollBackFrom(FIRST)
    const { rows: tables } = await db
      .connection(SCHEMA)
      .rawQuery(`select to_regclass('households') as households, to_regclass('loans') as loans`)
    if (tables[0].households || !tables[0].loans) throw new Error('Rolled back the wrong ones')
  }

  test('creates no household without users', async ({ assert }) => {
    await migrate('up')
    await rollBack()

    await migrate('up')

    assert.lengthOf(await rows('households'), 0)
    assert.lengthOf(await rows('household_members'), 0)
  })

  test('puts two users in "Home", owned by the first, and can go back', async ({ assert }) => {
    await migrate('up')
    await rollBack()
    const now = new Date()
    const people = ['first@example.com', 'second@example.com'].map((email) => ({
      email,
      password: 'hash',
      created_at: now,
    }))
    await db.connection(SCHEMA).table('users').multiInsert(people)
    const [first, second] = await rows('users')

    await migrate('up')

    const households = await rows('households')
    assert.lengthOf(households, 1)
    const [home] = households
    assert.equal(home.name, 'Home')
    assert.equal(home.owner_id, first.id)
    const members = await rows('household_members')
    assert.deepEqual(
      members.map((member) => [member.household_id, member.user_id]),
      [
        [home.id, first.id],
        [home.id, second.id],
      ]
    )
    const users = await rows('users')
    assert.deepEqual(
      users.map((user) => user.current_household_id),
      [home.id, home.id]
    )

    await rollBack()
    const before = await rows('users')
    assert.deepEqual(before, [first, second])
  })

  const insert = async (table: string, fields: Record<string, unknown>) => {
    const now = new Date()
    const [row] = await db
      .connection(SCHEMA)
      .table(table)
      .insert({ ...fields, created_at: now, updated_at: now })
      .returning('id')

    return row.id as number
  }

  const addUser = (email: string) => insert('users', { email, password: 'hash' })

  test('deletes the categories when there is nobody, and brings back the built-in ones', async ({
    assert,
  }) => {
    await migrate('up')
    await rollBack()
    const food = await insert('categories', { name: 'Food', kind: 'expense' })
    await insert('categories', { name: 'Groceries', kind: 'expense', parent_id: food })

    await migrate('up')
    assert.lengthOf(await rows('categories'), 0)

    await rollBack()
    const found = await rows('categories')
    assert.deepEqual(found.map((category) => category.system_key).sort(), [
      'bank_charges',
      'unrecorded_cash_expense',
      'unrecorded_cash_income',
    ])
  })

  test('gives the categories and their limits to "Home", and can go back', async ({ assert }) => {
    await migrate('up')
    await rollBack()
    await addUser('first@example.com')
    await addUser('second@example.com')
    const food = await insert('categories', { name: 'Food', kind: 'expense' })
    await insert('categories', { name: 'Groceries', kind: 'expense', parent_id: food })
    await insert('category_limits', { category_id: food, from_month: '2026-01', amount: 500 })
    await insert('budgets', { category_id: food, month: '2026-02', amount: 700 })
    const before = await rows('categories')

    await migrate('up')

    const [home] = await rows('households')
    const found = await rows('categories')
    assert.lengthOf(found, 5)
    assert.deepEqual(
      found.map((category) => category.household_id),
      Array(5).fill(home.id)
    )
    assert.lengthOf(await rows('category_limits'), 1)
    assert.lengthOf(await rows('budgets'), 1)

    await rollBackFrom(CATEGORIES)
    assert.deepEqual(await rows('categories'), before)
    assert.lengthOf(await rows('category_limits'), 1)
    assert.lengthOf(await rows('budgets'), 1)
  })

  test('refuses to guess which household the categories belong to', async ({ assert }) => {
    await migrate('up')
    await rollBackFrom(CATEGORIES)
    const user = await addUser('first@example.com')

    // Someone, but no household
    await assert.rejects(() => migrate('up'), /Cannot tell which household/)

    await insert('households', { name: 'Home', owner_id: user })
    await insert('households', { name: 'Office', owner_id: user })
    await assert.rejects(() => migrate('up'), /Cannot tell which household/)
    assert.lengthOf(await rows('categories'), 3)
  })

  test('goes back with several households, keeping what entries use', async ({ assert }) => {
    await migrate('up')
    const user = await addUser('first@example.com')
    const [home, office] = [
      await insert('households', { name: 'Home', owner_id: user }),
      await insert('households', { name: 'Office', owner_id: user }),
    ]
    const account = await insert('accounts', { name: 'Bank', type: 'bank', user_id: user })
    const add = (householdId: number, name: string, fields: Record<string, unknown> = {}) =>
      insert('categories', { household_id: householdId, name, kind: 'expense', ...fields })
    const charges = await add(home, 'Bank charges', { system_key: 'bank_charges' })
    await add(home, 'Food')
    const otherCharges = await add(office, 'Bank charges', { system_key: 'bank_charges' })
    const food = await add(office, 'Food')
    const groceries = await add(office, 'Groceries', { parent_id: food })
    const unused = await add(office, 'Rent')
    await add(office, 'Deposit', { parent_id: unused })
    for (const category of [otherCharges, groceries]) {
      await insert('transactions', {
        type: 'expense',
        amount: 100,
        date: '2026-01-01',
        from_account_id: account,
        category_id: category,
        created_by: user,
      })
    }

    await rollBackFrom(CATEGORIES)

    const entries = await rows('transactions')
    assert.deepEqual(
      entries.map((entry) => entry.category_id),
      [charges, groceries]
    )
    const found = await rows('categories')
    assert.deepEqual(
      found.map(({ name, system_key: key, archived_at: archived }) => [
        name,
        key,
        archived !== null,
      ]),
      [
        ['Bank charges', 'bank_charges', false],
        ['Food', null, false],
        ['Food', null, true],
        ['Groceries', null, true],
        ['Unrecorded cash', 'unrecorded_cash_expense', false],
        ['Unrecorded cash', 'unrecorded_cash_income', false],
      ]
    )
  })
})
