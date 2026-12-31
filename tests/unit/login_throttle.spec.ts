import { test } from '@japa/runner'
import limiter from '@adonisjs/limiter/services/main'
import { errors as authErrors } from '@adonisjs/auth'
import { errors as limiterErrors } from '@adonisjs/limiter'
import {
  FAILURES_PER_EMAIL_AND_IP,
  FAILURES_PER_IP,
  forgetFailedLogins,
  throttleLogin,
} from '#services/auth/login_throttle_service'
import { addressKey } from '#services/auth/rate_limit_service'

const email = 'guessed@example.com'

/** Addresses of one "/64", written in different ways, and one of the next */
const here = '2001:db8:1:2::1'
const nearby = '2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd'
const elsewhere = '2001:db8:1:3::1'

const fail = (ip: string, address = email) =>
  throttleLogin(address, ip, async () => {
    throw new authErrors.E_INVALID_CREDENTIALS('Invalid user credentials')
  }).catch((error) => {
    if (!(error instanceof authErrors.E_INVALID_CREDENTIALS)) throw error
  })

const succeed = (ip: string) => throttleLogin(email, ip, async () => 'in')

async function failTimes(times: number, ip: string) {
  for (let at = 0; at < times; at++) await fail(ip)
}

test.group('Failed sign-ins of one network', (group) => {
  group.each.setup(async () => {
    await limiter.clear(['memory'])
    return () => limiter.clear(['memory'])
  })

  test('are counted together for an IPv6 /64, and apart for another', async ({ assert }) => {
    await failTimes(FAILURES_PER_EMAIL_AND_IP, here)

    await assert.rejects(() => succeed(nearby), limiterErrors.E_TOO_MANY_REQUESTS as any)
    assert.equal(await succeed(elsewhere), 'in')
  })

  test('for any email are counted together too', async ({ assert }) => {
    for (let at = 0; at < FAILURES_PER_IP; at++) await fail(here, `${at}@example.com`)

    await assert.rejects(() => succeed(nearby), limiterErrors.E_TOO_MANY_REQUESTS as any)
    assert.equal(await succeed(elsewhere), 'in')
  })

  test('are cleared by a success from another address of the /64', async ({ assert }) => {
    await failTimes(FAILURES_PER_EMAIL_AND_IP - 1, here)
    await succeed(nearby)

    await failTimes(FAILURES_PER_EMAIL_AND_IP, here)
    await assert.rejects(() => succeed(here), limiterErrors.E_TOO_MANY_REQUESTS as any)
  })

  test('are cleared by a new password set from another address of the /64', async ({ assert }) => {
    await failTimes(FAILURES_PER_EMAIL_AND_IP, here)

    await forgetFailedLogins(email, nearby)

    assert.equal(await succeed(here), 'in')
  })

  test('are counted without the email itself in the key', async ({ assert }) => {
    await fail('192.0.2.1')

    const counted = limiter.use({ requests: FAILURES_PER_EMAIL_AND_IP, duration: '15 mins' })
    assert.isNull(await counted.get(`login:192.0.2.1:${email}`))
    const found = await counted.get(`login:192.0.2.1:${addressKey(email)}`)
    assert.equal(found?.consumed, 1)
    assert.notInclude(addressKey(email), 'guessed')
  })

  test('of IPv4 are counted by address, however it is written', async ({ assert }) => {
    await failTimes(FAILURES_PER_EMAIL_AND_IP, '192.0.2.1')

    await assert.rejects(
      () => succeed('::ffff:192.0.2.1'),
      limiterErrors.E_TOO_MANY_REQUESTS as any
    )
    assert.equal(await succeed('192.0.2.2'), 'in')
  })
})
