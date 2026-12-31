import OneSignalRemoval from '#models/onesignal_removal'
import User from '#models/user'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import type { TestContext } from '@japa/runner/core'
import { DateTime } from 'luxon'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import logger from '@adonisjs/core/services/logger'
import testUtils from '@adonisjs/core/services/test_utils'
import { laterWorkSettled } from '#services/system/after_answer_service'
import { deleteLogin } from '#services/workflows/login_deletion_service'
import { forgetAddress } from '#services/mail/onesignal_forget'
import {
  queueRemoval,
  removalSettings,
  startRemovals,
  sweepRemovals,
} from '#services/mail/onesignal_removal_service'
import { createPerson } from '#tests/helpers/households'

const APP_ID = '3b0c5f6e-1d2a-4c8b-9e7f-0a1b2c3d4e5f'
const KEY = 'os-test-key-123'
const EMAIL = 'nadia.secret@example.org'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/

type Answer = number | 'silent' | ((response: ServerResponse) => void)
type Cleanup = TestContext['cleanup']

const redirect = (response: ServerResponse) => {
  response.writeHead(307, { location: 'http://127.0.0.1:9/elsewhere' }).end()
}
const busy = (retryAfter: string) => (response: ServerResponse) => {
  response.writeHead(429, { 'retry-after': retryAfter }).end(`Slow down, ${EMAIL}`)
}

/** A OneSignal that gives these answers in turn, and then accepts everything */
async function oneSignal(cleanup: Cleanup, ...answers: Answer[]) {
  const received: { call: string; key?: string; body: any }[] = []
  const server = createServer((request, response) => {
    let text = ''
    request.on('data', (chunk) => (text += chunk))
    request.on('end', () => {
      const { method, url, headers } = request
      received.push({
        call: `${method} ${url}`,
        key: headers.authorization,
        body: text ? JSON.parse(text) : null,
      })
      const answer = answers[received.length - 1] ?? 202
      if (typeof answer === 'function') answer(response)
      else if (answer !== 'silent') response.writeHead(answer).end(`Words with ${EMAIL}`)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup(() => {
    server.closeAllConnections()
    server.close()
  })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  return { received, config: { appId: APP_ID, apiKey: KEY, url, time: 200 } }
}

test.group('Asking OneSignal to forget an address', () => {
  const id = '7e57d004-2b97-4e7a-b45f-5387367791cd'
  const users = `/apps/${APP_ID}/users`

  test('gives the address to a user of ours, and deletes that user', async ({
    assert,
    cleanup,
  }) => {
    const { received, config } = await oneSignal(cleanup, 201)

    assert.deepEqual(await forgetAddress(EMAIL, id, config), { done: true })

    assert.deepEqual(received, [
      {
        call: `POST ${users}`,
        key: `Key ${KEY}`,
        body: {
          identity: { external_id: id },
          subscriptions: [{ type: 'Email', token: EMAIL }],
        },
      },
      { call: `DELETE ${users}/by/external_id/${id}`, key: `Key ${KEY}`, body: null },
    ])
  })

  test('a user who is not there is gone', async ({ assert, cleanup }) => {
    const { config } = await oneSignal(cleanup, 200, 404)
    assert.deepEqual(await forgetAddress(EMAIL, id, config), { done: true })
  })

  test('says where it stopped, without anything of the address', async ({ assert, cleanup }) => {
    const cases: [Answer[], object][] = [
      [['silent'], { step: 'claim', status: null, retryAfter: 0 }],
      [[503], { step: 'claim', status: 503, retryAfter: 0 }],
      [[404], { step: 'claim', status: 404, retryAfter: 0 }],
      [[409], { step: 'claim', status: 409, retryAfter: 0 }],
      [[busy('120')], { step: 'claim', status: 429, retryAfter: 120_000 }],
      // Followed, it would take the key and the address with it
      [[redirect], { step: 'claim', status: 307, retryAfter: 0 }],
      [[202, 'silent'], { step: 'delete', status: null, retryAfter: 0 }],
      [[202, 503], { step: 'delete', status: 503, retryAfter: 0 }],
      [[202, busy('7')], { step: 'delete', status: 429, retryAfter: 7_000 }],
    ]
    for (const [answers, expected] of cases) {
      const { received, config } = await oneSignal(cleanup, ...answers)
      const outcome = await forgetAddress(EMAIL, id, config)
      assert.deepEqual(outcome, { done: false, ...expected } as typeof outcome)
      assert.lengthOf(received, answers.length)
    }
  })

  test('gives up without an answer in time, and with nobody there', async ({ assert, cleanup }) => {
    const { config } = await oneSignal(cleanup, 'silent')
    const started = performance.now()
    await forgetAddress(EMAIL, id, config)
    assert.isBelow(performance.now() - started, 1500)

    const nobody = { ...config, url: 'http://127.0.0.1:9' }
    const outcome = await forgetAddress(EMAIL, id, nobody)
    assert.containsSubset(outcome, { done: false, status: null })
    // A key that cannot be sent, which "fetch" names in its error
    const badKey = await forgetAddress(EMAIL, id, { ...config, apiKey: 'bad\nkey' })
    assert.containsSubset(badKey, { done: false, status: null })
  })
})

test.group('Addresses that OneSignal has to forget', (group) => {
  const logged: string[] = []
  const settings = { ...removalSettings }

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    await limiter.clear(['memory'])
    logged.length = 0
    const { warn, error } = logger
    const keep = (...args: unknown[]) => void logged.push(JSON.stringify(args))
    logger.warn = keep as typeof warn
    logger.error = keep as typeof error
    return async () => {
      await laterWorkSettled()
      Object.assign(logger, { warn, error })
      Object.assign(removalSettings, settings)
    }
  })

  async function use(cleanup: Cleanup, ...answers: Answer[]) {
    const { received, config } = await oneSignal(cleanup, ...answers)
    Object.assign(removalSettings, { inUse: true, config })
    return received
  }
  const queue = (email = EMAIL) => db.transaction((client) => queueRemoval(email, client))
  const only = () => OneSignalRemoval.query().firstOrFail()
  const minutesLeft = ({ nextAttemptAt }: OneSignalRemoval) =>
    Math.round(nextAttemptAt.diffNow('minutes').minutes)
  const makeDue = () =>
    OneSignalRemoval.query().update({ nextAttemptAt: DateTime.now().minus({ seconds: 1 }) })
  const assertQuiet = (assert: Assert) => {
    for (const line of logged) {
      for (const secret of ['nadia', 'example.org', KEY]) assert.notInclude(line, secret)
    }
  }

  test('nothing is kept or asked while mails go another way', async ({ assert, cleanup }) => {
    const received = await use(cleanup)
    removalSettings.inUse = false
    const person = await createPerson({ household: null, email: EMAIL })

    await deleteLogin(person, 'password', '203.0.113.5')
    await laterWorkSettled()
    await sweepRemovals()

    assert.lengthOf(await OneSignalRemoval.all(), 0)
    assert.lengthOf(received, 0)
  })

  test('deleting a login asks at once, and keeps nothing after it', async ({ assert, cleanup }) => {
    const received = await use(cleanup)
    const person = await createPerson({ household: null, email: EMAIL })

    await deleteLogin(person, 'password', '203.0.113.5')
    await laterWorkSettled()

    assert.lengthOf(received, 2)
    const [{ body }] = received
    assert.match(body.identity.external_id, UUID)
    assert.deepEqual(body.subscriptions, [{ type: 'Email', token: EMAIL }])
    assert.lengthOf(await OneSignalRemoval.all(), 0)
    assert.deepEqual(logged, [])
  })

  test('the address is encrypted while it waits', async ({ assert, cleanup }) => {
    await use(cleanup)
    await queue()

    const { address, externalId } = await only()
    assert.notInclude(address, 'nadia')
    assert.notInclude(Buffer.from(address, 'base64').toString(), 'nadia')
    assert.match(externalId, UUID)
  })

  test('a deletion that fails asks for nothing', async ({ assert, cleanup }) => {
    const received = await use(cleanup)
    await assert.rejects(
      () =>
        db.transaction(async (client) => {
          await queueRemoval(EMAIL, client)
          throw new Error('Not today')
        }),
      'Not today'
    )
    await sweepRemovals()
    assert.lengthOf(await OneSignalRemoval.all(), 0)
    assert.lengthOf(received, 0)
  })

  test('tries again with growing pauses, for as long as it takes', async ({ assert, cleanup }) => {
    const received = await use(cleanup, ...Array.from({ length: 8 }, (): Answer => 503))
    await queue()

    const pauses = []
    for (let time = 0; time < 8; time++) {
      await sweepRemovals()
      pauses.push(minutesLeft(await only()))
      // Not before its time
      await sweepRemovals()
      assert.lengthOf(received, time + 1)
      await makeDue()
    }
    assert.deepEqual(pauses, [1, 5, 15, 60, 360, 1440, 1440, 1440])

    await sweepRemovals()
    assert.lengthOf(await OneSignalRemoval.all(), 0)
    // The same user of ours each time
    const ids = received.filter(({ body }) => body).map(({ body }) => body.identity.external_id)
    assert.lengthOf(new Set(ids), 1)
    assert.lengthOf(logged, 8)
    assertQuiet(assert)
  })

  test('waits as long as OneSignal asks, but not for ever', async ({ assert, cleanup }) => {
    await use(cleanup, busy('1800'), busy('5'), busy('99999999'))
    await queue()

    const pauses = []
    for (let time = 0; time < 3; time++) {
      await sweepRemovals()
      pauses.push(minutesLeft(await only()))
      await makeDue()
    }
    assert.deepEqual(pauses, [30, 5, 7 * 24 * 60])
    assertQuiet(assert)
  })

  test('goes on after no answer, 503 and 404, whichever request it was', async ({
    assert,
    cleanup,
  }) => {
    const received = await use(cleanup, 'silent', 202, 'silent', 202, 503, 202, 404)
    await queue()
    for (let time = 0; time < 4; time++) {
      await sweepRemovals()
      await makeDue()
    }

    assert.lengthOf(await OneSignalRemoval.all(), 0)
    assert.lengthOf(received, 7)
    assertQuiet(assert)
  })

  test('a stop in the middle loses nothing', async ({ assert, cleanup }) => {
    const received = await use(cleanup, 202, 'silent')
    await queue()
    const { save } = OneSignalRemoval.prototype
    cleanup(() => void (OneSignalRemoval.prototype.save = save))

    // The process is gone while OneSignal has yet to answer the second request
    let claimed = false
    OneSignalRemoval.prototype.save = async function (this: OneSignalRemoval) {
      if (claimed) throw new Error('This process has stopped')
      claimed = true
      return save.call(this) as any
    }
    await assert.rejects(() => sweepRemovals(), 'This process has stopped')
    OneSignalRemoval.prototype.save = save

    // Another one leaves it alone while it may still be tried
    const row = await only()
    assert.equal(row.attempts, 1)
    assert.isAbove(row.nextAttemptAt.diffNow('seconds').seconds, 50)
    await sweepRemovals()
    assert.lengthOf(received, 2)

    await makeDue()
    await sweepRemovals()
    assert.lengthOf(await OneSignalRemoval.all(), 0)
    assert.lengthOf(received, 4)
    assert.equal(received[2].body.identity.external_id, received[0].body.identity.external_id)
  })

  test('a stop of the worker leaves the rest for the next one', async ({ assert, cleanup }) => {
    const stop = new AbortController()
    const received = await use(cleanup, 202, (response) => {
      stop.abort()
      response.writeHead(202).end()
    })
    for (const name of ['one', 'two', 'three']) await queue(`${name}@example.org`)

    await sweepRemovals(stop.signal)
    assert.lengthOf(received, 2)
    assert.lengthOf(await OneSignalRemoval.all(), 2)
    await sweepRemovals()
    assert.lengthOf(await OneSignalRemoval.all(), 0)
  })

  test('one that fails does not keep the others waiting', async ({ assert, cleanup }) => {
    await use(cleanup, 503)
    await queue('one@example.org')
    await queue('two@example.org')

    await sweepRemovals()
    assert.lengthOf(await OneSignalRemoval.all(), 1)
  })

  test('an address that is in use again is left to its new person', async ({ assert, cleanup }) => {
    const received = await use(cleanup)
    await queue()
    // Anyone can type it, so this one only waits
    const person = await createPerson({
      ...{ household: null, email: EMAIL, emailVerifiedAt: null },
    })
    await sweepRemovals()
    assert.lengthOf(await OneSignalRemoval.all(), 1)

    await person.merge({ emailVerifiedAt: DateTime.now() }).save()
    await makeDue()
    await sweepRemovals()
    assert.lengthOf(await OneSignalRemoval.all(), 0)
    assert.lengthOf(received, 0)

    // And asked for again with that one
    await deleteLogin(await User.findOrFail(person.id), 'password', '203.0.113.5')
    await laterWorkSettled()
    assert.lengthOf(received, 2)
  })

  test('one that cannot be read is said, and kept', async ({ assert, cleanup }) => {
    const received = await use(cleanup)
    await queue()
    await OneSignalRemoval.query().update({ address: 'from another key' })

    startRemovals()
    await laterWorkSettled()

    assert.lengthOf(received, 0)
    assert.equal(minutesLeft(await only()), 1)
    assert.include(logged[0], 'Was APP_KEY changed?')
  })
})
