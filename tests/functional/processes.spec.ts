import { test } from '@japa/runner'
import { once } from 'node:events'
import { request, type ClientRequest } from 'node:http'
import redis from '@adonisjs/redis/services/main'
import User from '#models/user'
import { browser, type Browser } from '#tests/helpers/browser'
import { createPerson } from '#tests/helpers/households'
import { found } from '#tests/helpers/run_child_app'
import {
  childPrefix,
  redisProxy,
  run,
  slowMailServer,
  startServer,
  startWorker,
  until,
  type AppProcess,
} from '#tests/helpers/app_process'

/**
 * Meowth as it runs on a server: several processes on one Redis, which are told
 * to stop. Each test starts the real app, which takes seconds.
 */

type Cleanup = Parameters<typeof startServer>[1]

/** Saved for good, as the other processes have to see them */
async function person(cleanup: Cleanup) {
  const user = await createPerson({
    household: null,
    email: `processes${process.hrtime.bigint()}@example.com`,
  })
  cleanup(async () => void (await User.query().where('id', user.id).delete()))

  return user
}

/** With the cookies that a form needs. Pages need built assets, so this one only redirects */
async function visitor(app: AppProcess) {
  const visit = browser({ url: app.url })
  await visit('/')

  return visit
}

async function signedIn(app: AppProcess, { email }: User) {
  const visit = await visitor(app)
  const { status } = await visit('/login', { email, password: 'password' })
  if (status !== 302) throw new Error(`Could not sign in: ${status}\n${app.output}`)

  return visit
}

/** The same browser, whose requests reach another process */
function elsewhere(app: AppProcess, visit: Browser) {
  const other = browser({ url: app.url })
  for (const [name, value] of visit.cookies) other.cookies.set(name, value)

  return other
}

async function openStream(visit: Browser, uid: string) {
  const response = await visit(`/__transmit/events?uid=${uid}`)
  if (response.status !== 200) throw new Error(`No stream: ${response.status}`)
  const stream = { isOpen: true }
  const reader = response.body!.getReader()
  const reading = (async () => {
    let chunk
    do chunk = await reader.read()
    while (!chunk.done)
  })()
  reading.catch(() => {}).finally(() => (stream.isOpen = false))

  return stream
}

/** How many processes heard it. The channel has the prefix, which ioredis leaves out */
const publish = (message: string) => redis.publish(`${childPrefix()}streams::close`, message)

/** Milliseconds */
async function timeOf(work: Promise<unknown>) {
  const start = performance.now()
  await work
  return performance.now() - start
}

/** A request for a link by mail, whose body is only sent with "finish" */
async function halfSent(app: AppProcess, email: string) {
  const { cookies } = await visitor(app)
  const body = JSON.stringify({ email })
  const sending: ClientRequest = request(`${app.url}/forgot-password`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': body.length,
      'referer': `${app.url}/forgot-password`,
      'x-xsrf-token': decodeURIComponent(cookies.get('XSRF-TOKEN')!),
      'cookie': [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
    },
  })
  const answer = once(sending, 'response').then(([response]) => {
    response.resume()
    return response.statusCode as number
  })
  answer.catch(() => {})
  sending.write(body.slice(0, 5))
  // Until the server has it
  await until('the request to arrive', () => sending.socket?.bytesWritten)

  return {
    answer,
    finish() {
      sending.end(body.slice(5))
      return answer
    },
  }
}

test.group('Logging out with several web processes', () => {
  test('ends the streams in the others, and nobody else’s', async ({ assert, cleanup }) => {
    const [user, other] = [await person(cleanup), await person(cleanup)]
    const settings = { SESSION_DRIVER: 'redis' }
    const [first, second] = await Promise.all([
      startServer(settings, cleanup),
      startServer(settings, cleanup),
    ])
    const visit = await signedIn(first, user)
    const here = await openStream(visit, 'here')
    const there = await openStream(elsewhere(second, visit), 'there')
    const others = await openStream(await signedIn(second, other), 'others')
    // Without the prefix, or for nobody
    await redis.publish('streams::close', String(other.id))
    for (const message of ['', 'x', '-1', '0', '1.5', '1e3', ` ${other.id}`, `${other.id};`]) {
      assert.equal(await publish(message), 2)
    }

    await visit('/logout', {})

    await until('the other stream to end', () => !there.isOpen, 3000)
    assert.isFalse(here.isOpen)
    assert.isTrue(others.isOpen)
  })

  test('so does deleting the login, and its session ends in all', async ({ assert, cleanup }) => {
    const [user, other] = [await person(cleanup), await person(cleanup)]
    const settings = { SESSION_DRIVER: 'redis' }
    const [first, second] = await Promise.all([
      startServer(settings, cleanup),
      startServer(settings, cleanup),
    ])
    const visit = await signedIn(first, user)
    const device = await signedIn(second, user)
    const here = await openStream(visit, 'here')
    const there = await openStream(device, 'there')
    const others = await openStream(await signedIn(second, other), 'others')

    const response = await visit('/account/delete', { password: 'password' })

    assert.equal(response.headers.get('location'), '/account/deleted')
    await until('the other stream to end', () => !there.isOpen, 3000)
    assert.isFalse(here.isOpen)
    assert.isTrue(others.isOpen)
    const again = await device('/account')
    assert.equal(again.headers.get('location'), '/login')
  })

  test('a password reset by a command ends them at once', async ({ assert, cleanup }) => {
    const [user, other] = [await person(cleanup), await person(cleanup)]
    const server = await startServer({ SESSION_DRIVER: 'redis' }, cleanup)
    const stream = await openStream(await signedIn(server, user), 'reset')
    const others = await openStream(await signedIn(server, other), 'others')

    // Fails if the command does not end by itself
    const { id } = await found('resetPassword', {
      REDIS_KEY_PREFIX: childPrefix(),
      SESSION_DRIVER: 'redis',
      RESET_EMAIL: user.email,
    })

    assert.equal(id, user.id)
    await until('the stream to end', () => !stream.isOpen, 1000)
    assert.isTrue(others.isOpen)
  })

  for (const trouble of ['cut', 'silence'] as const) {
    const name = trouble === 'cut' ? 'is down' : 'does not answer'
    test(`works in its own process while Redis ${name}`, async ({ assert, cleanup }) => {
      const [user, other] = [await person(cleanup), await person(cleanup)]
      const proxy = await redisProxy(cleanup)
      const server = await startServer(proxy.settings, cleanup)
      const visit = await signedIn(server, user)
      const stream = await openStream(visit, 'own')
      const kept = await openStream(await signedIn(server, other), 'kept')
      await proxy[trouble]()

      assert.isBelow(await timeOf(visit('/logout', {})), 1000)
      await until('the stream to end', () => !stream.isOpen, 500)
      assert.isTrue(kept.isOpen)
      assert.isTrue(server.isRunning())

      if (trouble === 'cut') {
        await proxy.restore()
        const again = await openStream(await signedIn(server, user), 'again')
        await until('the subscription', async () => (await publish('0')) === 1)
        // The logout may arrive late as well, and end this one before it
        await publish(String(user.id))
        await until('the new stream to end', () => !again.isOpen, 3000)
        assert.isTrue(kept.isOpen)
      }

      server.signal('SIGTERM')
      assert.equal(await server.ended(), 0)
    })
  }
})

/**
 * Shorter than the mails of these tests take, so that they are lost if they are
 * not waited for before the connections close
 */
const SHORT_CLOSING = { TEST_STOP_CLOSING: '500' }

test.group('Stopping a process', () => {
  test('answers what it has and delivers the mail of that', async ({ assert, cleanup }) => {
    const user = await person(cleanup)
    const mail = await slowMailServer(1000, cleanup)
    const server = await startServer({ ...mail.settings, ...SHORT_CLOSING }, cleanup)
    // An open stream must not hold it up
    const stream = await openStream(await signedIn(server, user), 'open')
    const sent = await halfSent(server, user.email)

    server.signal('SIGTERM')
    await until('the stream to end', () => !stream.isOpen, 2000)
    await until('the server to close', () =>
      fetch(`${server.url}/health`).then(
        () => false,
        () => true
      )
    )
    assert.equal(await sent.finish(), 302)

    assert.equal(await server.ended(), 0)
    assert.lengthOf(mail.mails, 1)
    assert.include(mail.mails[0], user.email)
    assert.notInclude(server.output, 'Gave up')
  })

  test('is not held up by a mail that never ends', async ({ assert, cleanup }) => {
    const user = await person(cleanup)
    const mail = await slowMailServer(Infinity, cleanup)
    const limits = { TEST_STOP_WORK: '1000', TEST_STOP_CLOSING: '700' }
    const server = await startServer({ ...mail.settings, ...limits }, cleanup)
    const visit = await visitor(server)
    await visit('/forgot-password', { email: user.email })
    await until('the mail', () => mail.arriving === 1)

    server.signal('SIGTERM')
    const time = await timeOf(server.ended())

    assert.equal(await server.ended(), 0)
    assert.isAtLeast(time, 900)
    assert.isBelow(time, 3000)
    assert.include(server.output, 'Gave up unfinished work when stopping')
    assert.include(server.output, 'ResetPasswordMail')
    assert.include(server.output, 'Stopped without waiting for what is still open')
    assert.notInclude(server.output, user.email)
  })

  test('is not held up by a request that never ends', async ({ assert, cleanup }) => {
    const user = await person(cleanup)
    const limits = { TEST_STOP_WORK: '1000', TEST_STOP_CLOSING: '700' }
    const server = await startServer(limits, cleanup)
    const sent = await halfSent(server, user.email)

    server.signal('SIGTERM')
    const time = await timeOf(server.ended())

    assert.equal(await server.ended(), 0)
    assert.isBelow(time, 3000)
    await assert.rejects(() => sent.answer)
    assert.include(server.output, 'Cut off requests')
  })

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    test(`the worker delivers its mails on ${signal}`, async ({ assert, cleanup }) => {
      const mail = await slowMailServer(1000, cleanup)
      const worker = await startWorker({ ...mail.settings, ...SHORT_CLOSING }, cleanup)
      worker.signal('SIGUSR2')
      await until('the mail', () => mail.arriving === 1)

      worker.signal(signal)

      assert.equal(await worker.ended(), 0)
      assert.lengthOf(mail.mails, 1)
      assert.notInclude(worker.output, 'Gave up')
    })
  }
})

test.group('A process of PM2', () => {
  const asPm2 = { asPm2: true }

  for (const [kind, start] of [
    ['web server', startServer],
    ['worker', startWorker],
  ] as const) {
    test(`the ${kind} ends by itself when stopped`, async ({ assert, cleanup }) => {
      const app = await start({}, cleanup, asPm2)
      // Stopped while it is still subscribing, a web server can end with an error
      if (start === startServer) {
        await until('the subscription', async () => (await publish('0')) === 1)
      }

      app.signal('SIGTERM')

      assert.equal(await app.ended(), 0, app.output)
      assert.notInclude(app.output, 'Stopped without waiting')
    })
  }

  for (const args of [['bin/server.ts'], ['ace.js', 'worker']]) {
    test(`ends when "${args.join(' ')}" fails to start`, async ({ assert, cleanup }) => {
      const app = run(args, { DB_POOL_MAX: 'none' }, cleanup, asPm2)

      await until('the process to end', () => !app.isRunning(), 20_000)

      assert.equal(await app.ended(), 1)
      assert.include(app.output, 'DB_POOL_MAX')
    })
  }
})
