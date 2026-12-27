import env from '#start/env'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'

test.group('Database', () => {
  test('connects to the test database', async ({ assert }) => {
    const { rows } = await db.rawQuery('select current_database() as name')

    assert.match(rows[0].name, /^meowth_test_(unit|functional|browser)(_\d{1,2})?$/)
    assert.equal(rows[0].name, env.get('DB_DATABASE'))
  })
})
