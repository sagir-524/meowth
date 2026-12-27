import { test } from '@japa/runner'
import { milliseconds, visibleBindings } from '#services/query_log'

test.group('Query log', () => {
  test('shows the values of ordinary queries', ({ assert }) => {
    const sql = 'select * from "accounts" where "id" = ?'
    assert.deepEqual(visibleBindings({ sql, bindings: [4] }), [4])
  })

  test('hides values that may be secret', ({ assert }) => {
    for (const sql of [
      'update "users" set "password" = ? where "id" = ?',
      'insert into "remember_me_tokens" ("hash") values (?)',
      'select * from "push_subscriptions" where "endpoint" = ?',
    ]) {
      assert.equal(visibleBindings({ sql, bindings: ['secret'] }), '[hidden]')
    }
  })

  test('gives durations in milliseconds', ({ assert }) => {
    assert.equal(milliseconds([1, 234_567_890]), 1234.57)
    assert.equal(milliseconds([0, 1_250_000]), 1.25)
  })
})
