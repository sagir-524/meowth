import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import loggerConfig from '#config/logger'
import { milliseconds, visibleBindings, visibleError, visibleUrl } from '#services/query_log'
import { createPerson } from '#tests/helpers/households'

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
      'insert into "onesignal_removals" ("address") values (?)',
      'select * from "users" where "email" = ?',
      'update "notifications" set "person_name" = ? where "person_email" = ?',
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

test.group('Errors in the log', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  const VALUE = 'private@example.com'

  /** What PostgreSQL answers to a query that it refuses */
  async function refusal(sql: string, bindings: unknown[] = []) {
    const client = await db.transaction()
    const error = await client.rawQuery(sql, bindings as string[]).then(
      () => null,
      (thrown: Error) => thrown
    )
    await client.rollback()
    if (!error) throw new Error('This query was not refused')
    return error
  }

  test('every logger of the app cleans them', ({ assert }) => {
    for (const { serializers } of Object.values(loggerConfig.loggers)) {
      assert.strictEqual(serializers.err, visibleError)
    }
  })

  for (const { title, sql, bindings, stays } of [
    {
      title: 'a value that is there already',
      sql: "insert into users (email, password, created_at) select email, 'x', now() from users",
      stays: 'users_email_unique',
    },
    {
      title: 'the whole row, when one is refused',
      sql: 'insert into users (email, created_at) values (?, now())',
      bindings: [VALUE],
      stays: 'password',
    },
    {
      title: 'a value of the wrong type',
      sql: 'select * from users where id = ?',
      bindings: [VALUE],
      stays: 'invalid input syntax for type integer',
    },
    {
      title: 'a number that is too large',
      sql: 'select ?::integer',
      bindings: ['98765432109876'],
      stays: 'is out of range|value',
    },
  ]) {
    test(`have no private values: ${title}`, async ({ assert }) => {
      await createPerson({ email: VALUE })
      const error = await refusal(sql, bindings)
      const secrets = new RegExp(`${VALUE}|98765432109876`)
      // Or this would test nothing
      assert.match(JSON.stringify([error, error.message]), secrets)

      for (const thrown of [error, new Error('Could not save', { cause: error })]) {
        const shown = JSON.stringify(visibleError(thrown))
        assert.notMatch(shown, secrets)
        assert.match(shown, new RegExp(stays))
      }
    })
  }

  test('keep everything else, also what is no error', ({ assert }) => {
    const error = Object.assign(new Error('Could not: "this"'), { code: 'ECONNREFUSED', port: 1 })
    const shown = visibleError(error) as Record<string, unknown>

    assert.equal(shown.message, 'Could not: "this"')
    assert.equal(shown.code, 'ECONNREFUSED')
    assert.equal(shown.port, 1)
    assert.include(shown.stack, 'query_log.spec')
    assert.equal(visibleError('text'), 'text')
    assert.isUndefined(visibleError(undefined))
  })
})
