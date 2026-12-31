import { test } from '@japa/runner'
import type { TestContext } from '@japa/runner/core'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { inspect } from 'node:util'
import emitter from '@adonisjs/core/services/emitter'
import logger from '@adonisjs/core/services/logger'
import { BaseMail, Mailer } from '@adonisjs/mail'
import InvitationMail from '#mails/invitation_mail'
import ResetPasswordMail from '#mails/reset_password_mail'
import VerifyEmailMail from '#mails/verify_email_mail'
import { mailsSettled, sendMail } from '#services/mail/mail_service'
import {
  ONESIGNAL_TIMES,
  ONESIGNAL_URL,
  OneSignalTransport,
} from '#services/mail/onesignal_transport'
import { sendMailsWith } from '../helpers/mail.js'

const APP_ID = '3b0c5f6e-1d2a-4c8b-9e7f-0a1b2c3d4e5f'
const KEY = 'os-test-key-123'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/
const EMAIL = 'nadia.secret@example.org'
const TOKEN = 'tok-SECRET-abc123'
/** What OneSignal writes can have the address in it */
const THEIR_WORDS = `No mailbox for ${EMAIL}`

/** Short, so that tests do not wait. The pause tells the tries apart */
const TIMES = { total: 2000, perTry: 300, pause: 20 }

interface Received {
  method?: string
  url?: string
  headers: IncomingHttpHeaders
  body: Record<string, any>
}

type Answer = (response: ServerResponse) => void
type Cleanup = TestContext['cleanup']

const answer =
  (status: number, body: unknown, headers: Record<string, string> = {}): Answer =>
  (response) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers })
    response.end(typeof body === 'string' ? body : JSON.stringify(body))
  }

const sent = answer(200, { id: 'mail-1' })
const refused = (status: number, headers?: Record<string, string>) =>
  answer(status, { errors: [THEIR_WORDS] }, headers)
const silent: Answer = () => {}
const endless: Answer = (response) => {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.write('{"id":"mail-1"')
}

/** A OneSignal that gives these answers in turn, and then the last one again */
async function oneSignal(cleanup: Cleanup, ...answers: Answer[]) {
  const received: Received[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const { method, url, headers } = request
      received.push({ method, url, headers, body: body ? JSON.parse(body) : {} })
      const next = answers[Math.min(received.length, answers.length) - 1]
      next(response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup(() => {
    server.closeAllConnections()
    server.close()
  })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/notifications?c=email`

  return { received, url }
}

function mailerTo(url: string, times = TIMES, apiKey = KEY) {
  const transport = new OneSignalTransport({ appId: APP_ID, apiKey, url, times })

  return new Mailer('onesignal', transport, emitter, {
    from: { address: 'meowth@example.com', name: 'Meowth' },
  })
}

const resetMail = () => new ResetPasswordMail({ email: EMAIL, token: TOKEN, hours: 1 })

/** The error of a send that must fail, and how long that took */
async function failureOf(mailer: ReturnType<typeof mailerTo>) {
  const started = performance.now()
  try {
    await mailer.send(resetMail())
  } catch (error) {
    return { error: error as Error & Record<string, any>, took: performance.now() - started }
  }
  throw new Error('The mail was sent')
}

test.group('Mail through OneSignal | sending', () => {
  test('posts the mail with the key and the sender', async ({ assert, cleanup }) => {
    const { received, url } = await oneSignal(cleanup, sent)

    const response = await mailerTo(url).send(resetMail())

    assert.equal(response.messageId, 'mail-1')
    assert.lengthOf(received, 1)
    const [{ method, url: path, headers, body }] = received
    assert.equal(method, 'POST')
    assert.equal(path, '/notifications?c=email')
    assert.equal(headers.authorization, `Key ${KEY}`)
    assert.equal(headers['content-type'], 'application/json')

    const { email_body: html, idempotency_key: idempotencyKey, ...rest } = body
    assert.match(idempotencyKey, UUID)
    assert.include(html, `https://meowth.example.com/reset-password/link?token=${TOKEN}`)
    assert.deepEqual(rest, {
      app_id: APP_ID,
      email_to: [EMAIL],
      email_subject: 'Set a new password for Meowth',
      email_from_name: 'Meowth',
      email_from_address: 'meowth@example.com',
      disable_email_click_tracking: true,
      include_unsubscribed: true,
    })
  })

  test('only mails about the own account reach those who unsubscribed', async ({
    assert,
    cleanup,
  }) => {
    /** A kind of mail that says nothing about it */
    class NewMail extends BaseMail {
      subject = 'Something new'
      prepare() {
        this.message.to(EMAIL).html('<p>News</p>')
      }
    }
    const { received, url } = await oneSignal(cleanup, sent)
    const data = { email: EMAIL, token: TOKEN }

    for (const mail of [
      new VerifyEmailMail({ ...data, hours: 24 }),
      new ResetPasswordMail({ ...data, hours: 1 }),
      new InvitationMail({ ...data, inviter: 'rafi@example.com', days: 7 }),
      new NewMail(),
    ]) {
      await mailerTo(url).send(mail)
    }

    assert.deepEqual(
      received.map(({ body }) => body.include_unsubscribed),
      [true, true, false, false]
    )
    for (const { body } of received) assert.isTrue(body.disable_email_click_tracking)
    assert.lengthOf(new Set(received.map(({ body }) => body.idempotency_key)), 4)
  })

  test('the HTML of each mail has every link and address of its text', async ({ assert }) => {
    const data = { email: EMAIL, token: TOKEN }

    for (const mail of [
      new VerifyEmailMail({ ...data, hours: 24 }),
      new ResetPasswordMail({ ...data, hours: 1 }),
      new InvitationMail({ ...data, inviter: 'rafi@example.com', days: 7 }),
    ]) {
      await mail.buildWithContents()
      const { html, text } = mail.message.nodeMailerMessage
      const found = String(text).match(/https?:\S+|\S+@\S+\.[a-z]+/g) ?? []
      assert.isAbove(found.length, 1)
      for (const part of found) assert.include(String(html), part)
    }
  })

  test('leaves nothing that OneSignal could read as a template', async ({ assert, cleanup }) => {
    const { received, url } = await oneSignal(cleanup, sent)
    class Typed extends BaseMail {
      prepare() {
        this.message.to(EMAIL).html('<style>p {a: b}</style>{{{ user.email }}} {% if a %}')
      }
    }

    await mailerTo(url).send(new Typed())

    assert.equal(
      received[0].body.email_body,
      '<style>p {a: b}</style>&#123;&#123;{ user.email }}} &#123;% if a %}'
    )
  })

  test('counts an answer that sent nothing as a failure: {$self}')
    .with([
      JSON.stringify({ id: '', errors: ['All included players are not subscribed'] }),
      JSON.stringify({ id: 'mail-1', errors: { invalid_email_tokens: [EMAIL] } }),
      JSON.stringify({ errors: [THEIR_WORDS] }),
      'null',
      '<html>',
    ])
    .run(async ({ assert, cleanup }, body) => {
      const { received, url } = await oneSignal(cleanup, answer(200, body), sent)

      const { error } = await failureOf(mailerTo(url))

      assert.equal(error.code, 'E_ONESIGNAL_NOT_SENT')
      assert.lengthOf(received, 1)
    })

  test('refuses a mail that it could only send in part', async ({ assert, cleanup }) => {
    const { received, url } = await oneSignal(cleanup, sent)
    const incomplete = [
      (mail: BaseMail) => mail.message.to(EMAIL).text('No HTML'),
      (mail: BaseMail) => mail.message.to(EMAIL).html('<p>a</p>').bcc('other@example.com'),
      (mail: BaseMail) =>
        mail.message.to(EMAIL).html('<p>a</p>').attachData(Buffer.from('a'), { filename: 'a' }),
    ]

    for (const prepare of incomplete) {
      class Incomplete extends BaseMail {
        prepare() {
          prepare(this)
        }
      }
      await assert.rejects(() => mailerTo(url).send(new Incomplete()), /can be sent/)
    }
    assert.lengthOf(received, 0)
  })
})

test.group('Mail through OneSignal | trying again', () => {
  test('tries again after {$self}, with the same idempotency key')
    .with(['a 503', 'a 429', 'no answer', 'an answer that never ends'])
    .run(async ({ assert, cleanup }, what) => {
      const first = {
        'a 503': refused(503),
        'a 429': refused(429),
        'no answer': silent,
        'an answer that never ends': endless,
      }[what]!
      const { received, url } = await oneSignal(cleanup, first, first, sent)

      const response = await mailerTo(url).send(resetMail())

      assert.equal(response.messageId, 'mail-1')
      assert.lengthOf(received, 3)
      assert.lengthOf(new Set(received.map(({ body }) => body.idempotency_key)), 1)
    })

  test('gives up after three tries', async ({ assert, cleanup }) => {
    const { received, url } = await oneSignal(cleanup, refused(503))

    const { error } = await failureOf(mailerTo(url))

    assert.equal(error.code, 'E_ONESIGNAL_REFUSED')
    assert.equal(error.responseCode, 503)
    assert.lengthOf(received, 3)
  })

  test('does not try again after a {$self}')
    .with([400, 401, 403, 500])
    .run(async ({ assert, cleanup }, status) => {
      const { received, url } = await oneSignal(cleanup, refused(status), sent)

      const { error } = await failureOf(mailerTo(url))

      assert.equal(error.responseCode, status)
      assert.lengthOf(received, 1)
    })

  test('waits as long as Retry-After asks', async ({ assert, cleanup }) => {
    const { received, url } = await oneSignal(cleanup, refused(429, { 'retry-after': '1' }), sent)
    const started = performance.now()

    await mailerTo(url).send(resetMail())

    assert.isAtLeast(performance.now() - started, 990)
    assert.lengthOf(received, 2)
  })

  test('gives up at once when Retry-After ends too late: {$self}')
    .with(['seconds', 'a date'])
    .run(async ({ assert, cleanup }, form) => {
      // Past the 2 seconds that all tries have, and short, so a wait would not hang the run
      const after = form === 'seconds' ? '3' : new Date(Date.now() + 4000).toUTCString()
      const { received, url } = await oneSignal(
        cleanup,
        refused(429, { 'retry-after': after }),
        sent
      )

      const { error, took } = await failureOf(mailerTo(url))

      assert.equal(error.responseCode, 429)
      assert.isBelow(took, 500)
      assert.lengthOf(received, 1)
    })

  test('ends in time when {$self}')
    .with(['no answer comes', 'no answer ends'])
    .run(async ({ assert, cleanup }, what) => {
      const { received, url } = await oneSignal(
        cleanup,
        what === 'no answer comes' ? silent : endless
      )
      // The tries alone would take longer than all of them may
      const times = { total: 600, perTry: 450, pause: 20 }

      const { error, took } = await failureOf(mailerTo(url, times))

      assert.equal(error.code, 'E_ONESIGNAL_NO_ANSWER')
      assert.isBelow(took, 800)
      assert.lengthOf(received, 2)
    })

  test('the app gives a mail at most 15 seconds, with room for three tries', ({ assert }) => {
    const { total, perTry, pause } = ONESIGNAL_TIMES

    assert.isAtMost(total, 15_000)
    assert.isAtMost(3 * perTry + pause + 2 * pause, total)
    assert.equal(ONESIGNAL_URL, 'https://api.onesignal.com/notifications?c=email')
  })

  test('does not follow a redirect with the key', async ({ assert, cleanup }) => {
    const elsewhere = await oneSignal(cleanup, sent)
    const { received, url } = await oneSignal(
      cleanup,
      refused(307, { location: elsewhere.url }),
      sent
    )

    const { error } = await failureOf(mailerTo(url))

    assert.equal(error.responseCode, 307)
    assert.lengthOf(received, 1)
    assert.lengthOf(elsewhere.received, 0)
  })
})

test.group('Mail through OneSignal | the log', () => {
  /** Everything the app logs while this test runs */
  function capturedLog(cleanup: Cleanup) {
    const lines: unknown[] = []
    for (const level of ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const) {
      const original = logger[level]
      logger[level] = ((...line: unknown[]) => void lines.push(line)) as typeof original
      cleanup(() => void (logger[level] = original))
    }

    return lines
  }

  test('a failed send is logged without anything secret: {$self}')
    .with(['refused', 'not sent', 'no answer', 'no server', 'a key that fits no header'])
    .run(async ({ assert, cleanup }, what) => {
      const answers = {
        'refused': refused(400),
        'not sent': answer(200, { id: '', errors: [THEIR_WORDS] }),
        'no answer': silent,
        'no server': silent,
        'a key that fits no header': sent,
      }
      const server = await oneSignal(cleanup, answers[what as keyof typeof answers])
      const mailer = mailerTo(
        what === 'no server' ? 'http://127.0.0.1:1/' : server.url,
        { total: 500, perTry: 100, pause: 10 },
        what === 'a key that fits no header' ? `${KEY}\nsecond line` : KEY
      )
      // What "sendMail" hands to the mail service goes through this transport
      let failure: unknown
      sendMailsWith(
        (mail) =>
          mailer.send(mail as BaseMail).catch((error) => {
            failure = error
            throw error
          }),
        cleanup
      )
      const lines = capturedLog(cleanup)

      sendMail(resetMail())
      await mailsSettled()

      assert.lengthOf(lines, 1)
      // As a logger could see it, with the messages and causes of errors
      const log = inspect([lines, failure], { depth: 10 })
      assert.include(log, 'E_ONESIGNAL_')
      assert.include(log, 'ResetPasswordMail')
      for (const secret of [
        EMAIL,
        'nadia',
        TOKEN,
        KEY,
        APP_ID,
        'token=',
        'reset-password',
        'Set a new password',
        'No mailbox',
        'meowth@example.com',
      ]) {
        assert.notInclude(log, secret)
      }
    })
})
