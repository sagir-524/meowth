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

  /** Back to how the app was before households */
  async function rollBack() {
    const done = await rows('adonis_schema')
    await migrate('down', done.filter(({ name }) => name >= FIRST).length)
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
})
