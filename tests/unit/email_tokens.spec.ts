import User from '#models/user'
import EmailToken from '#models/email_token'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { hashToken, issueToken, ownerOfToken } from '#services/auth/email_token_service'
import { verifyEmail } from '#services/auth/email_verification_service'
import { visibleBindings } from '#utils/query_log'
import { clientNetwork, waitFor } from '#services/auth/rate_limit_service'
import { errors } from '@adonisjs/limiter'
import { createPerson, removePeople } from '#tests/helpers/households'

const newcomer = () => createPerson({ household: null, emailVerifiedAt: null })

async function linkFor(person: User) {
  const { token } = await issueToken(person, 'verify_email', 24)
  return hashToken(token)
}

const isVerified = async ({ id }: User) => {
  const { emailVerifiedAt } = await User.findOrFail(id)
  return emailVerifiedAt !== null
}

test.group('Email tokens', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('store a hash, the address and when they end', async ({ assert }) => {
    const person = await newcomer()

    const { token, email } = await issueToken(person, 'verify_email', 24)

    const row = await EmailToken.findByOrFail('userId', person.id)
    assert.equal(email, person.email)
    assert.equal(row.email, person.email)
    assert.equal(row.hash, hashToken(token))
    assert.notInclude(JSON.stringify(row), token)
    assert.isNull(row.usedAt)
    const hours = row.expiresAt.diff(DateTime.now(), 'hours').hours
    assert.approximately(hours, 24, 0.01)
  })

  test('work once, for their own person', async ({ assert }) => {
    const [person, other] = [await newcomer(), await newcomer()]
    const hash = await linkFor(person)
    await linkFor(other)

    assert.equal(await ownerOfToken(hash, 'verify_email'), person.id)
    assert.isFalse(await verifyEmail(other, hash))
    assert.isTrue(await verifyEmail(person, hash))
    assert.isFalse(await verifyEmail(person, hash))

    assert.isNull(await ownerOfToken(hash, 'verify_email'))
    assert.isTrue(await isVerified(person))
    assert.isFalse(await isVerified(other))
  })

  test('end when a newer one is made, which can be used again', async ({ assert }) => {
    const person = await newcomer()
    const first = await linkFor(person)
    assert.isTrue(await verifyEmail(person, first))
    const second = await linkFor(person)
    const third = await linkFor(person)

    assert.isNull(await ownerOfToken(second, 'verify_email'))
    assert.isFalse(await verifyEmail(person, second))
    assert.isTrue(await verifyEmail(person, third))
    assert.lengthOf(await EmailToken.query().where('userId', person.id), 1)
  })

  test('are only for their purpose and for the address they were sent to', async ({ assert }) => {
    const person = await newcomer()
    const { token } = await issueToken(person, 'reset_password', 1)
    const reset = hashToken(token)
    assert.isNull(await ownerOfToken(reset, 'verify_email'))
    assert.isFalse(await verifyEmail(person, reset))

    const hash = await linkFor(person)
    // It ends no token for something else
    assert.equal(await ownerOfToken(reset, 'reset_password'), person.id)
    await User.query().where('id', person.id).update({ email: 'moved@example.com' })
    assert.isNull(await ownerOfToken(hash, 'verify_email'))
    // Also for someone who was looked up before the address changed
    assert.isFalse(await verifyEmail(person, hash))
    assert.isFalse(await isVerified(person))
  })

  test('are hidden in the query log', async ({ assert, cleanup }) => {
    const queries: { sql: string; bindings: unknown[] }[] = []
    const client = db.connection().getWriteClient()
    const keep = (query: (typeof queries)[number]) => queries.push(query)
    client.on('query', keep)
    cleanup(() => void client.removeListener('query', keep))
    const person = await newcomer()

    const hash = await linkFor(person)
    await ownerOfToken(hash, 'verify_email')
    await verifyEmail(person, hash)

    const secret = queries.filter(({ bindings }) => bindings?.includes(hash))
    assert.isAtLeast(secret.length, 3)
    for (const query of secret) assert.equal(visibleBindings(query), '[hidden]')
  })
})

test.group('Email tokens, committed', () => {
  test('used twice at once work once', async ({ assert, cleanup }) => {
    const person = await newcomer()
    cleanup(() => removePeople(person.id))
    const hash = await linkFor(person)

    const results = await Promise.all([1, 2, 3].map(() => verifyEmail(person, hash)))

    assert.sameMembers(results, [true, false, false])
  })

  test('made at the same time leave one', async ({ assert, cleanup }) => {
    const person = await newcomer()
    cleanup(() => removePeople(person.id))

    const hashes = await Promise.all([1, 2, 3].map(() => linkFor(person)))

    const owners = await Promise.all(hashes.map((hash) => ownerOfToken(hash, 'verify_email')))
    assert.sameMembers(owners, [person.id, null, null])
  })
})

test.group('Rate limits', () => {
  test('take an IPv6 network, and an IPv4 address, for one client', ({ assert }) => {
    for (const [ip, network] of [
      ['203.0.113.9', '203.0.113.9'],
      ['::ffff:203.0.113.9', '203.0.113.9'],
      ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
      ['2001:0DB8:0001:0002::1', '2001:db8:1:2::/64'],
      ['2001:db8::1', '2001:db8:0:0::/64'],
      ['2001:db8:0:0:1::', '2001:db8:0:0::/64'],
      ['::1', '0:0:0:0::/64'],
      ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ]) {
      assert.equal(clientNetwork(ip), network, ip)
    }
  })

  test('say when to try again', ({ assert }) => {
    for (const [availableIn, words] of [
      [0, 'in 1 minute'],
      [61, 'in 2 minutes'],
      [3600, 'in 60 minutes'],
      [5401, 'in 2 hours'],
      [86_400, 'in 24 hours'],
    ] as const) {
      const response = { limit: 1, remaining: 0, consumed: 1, availableIn }
      assert.equal(waitFor(new errors.E_TOO_MANY_REQUESTS(response as never)), words)
    }
  })
})
