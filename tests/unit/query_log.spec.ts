import { test } from '@japa/runner'
import { milliseconds, visibleBindings, visibleUrl } from '#services/query_log'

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
      'select * from "email_tokens" where "hash" = ?',
      'update "invitations" set "hash" = ? where "id" = ?',
    ]) {
      assert.equal(visibleBindings({ sql, bindings: ['secret'] }), '[hidden]')
    }
  })

  test('hides the token of a link, however it is written', ({ assert }) => {
    assert.equal(visibleUrl('/transactions?q=tea&month=all'), '/transactions?q=tea&month=all')
    assert.equal(visibleUrl('/login'), '/login')
    for (const query of ['token=abc', 'token[]=abc', '%74oken=abc', 'token[a]=abc', 'TOKEN=abc']) {
      assert.equal(visibleUrl(`/link?a=1&${query}&b=2`), '/link?a=1&token=[hidden]&b=2')
    }
    assert.notInclude(visibleUrl('/link?a?token=1&token=abc?token=abc'), 'abc')
  })

  test('gives durations in milliseconds', ({ assert }) => {
    assert.equal(milliseconds([1, 234_567_890]), 1234.57)
    assert.equal(milliseconds([0, 1_250_000]), 1.25)
  })
})
