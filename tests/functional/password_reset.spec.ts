import User from '#models/user'
import EmailToken from '#models/email_token'
import PushSubscription from '#models/push_subscription'
import { createHash } from 'node:crypto'
import { inspect } from 'node:util'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import app from '@adonisjs/core/services/app'
import hash from '@adonisjs/core/services/hash'
import logger from '@adonisjs/core/services/logger'
import limiter from '@adonisjs/limiter/services/main'
import { SessionCollection } from '@adonisjs/session'
import testUtils from '@adonisjs/core/services/test_utils'
import { resetPassword } from '#services/auth/user_account_service'
import { trackStream } from '#services/system/live_stream_service'
import { FAILURES_PER_EMAIL_AND_IP } from '#services/auth/login_throttle_service'
import {
  RESET_MAILS_PER_DAY,
  RESET_MAILS_PER_HOUR,
  RESET_MAILS_PER_IP,
  resetLinksSettled,
  RESETS_PER_IP,
} from '#services/auth/password_reset_service'
import {
  baseUrl,
  browser,
  inertiaPage,
  readPage,
  type Browser,
  comparableHeaders,
} from '#tests/helpers/browser'
import { createPerson, removePeople } from '#tests/helpers/households'
import {
  forgetMails,
  resetLink,
  resetLinks,
  resetMails,
  sendMailsWith,
  verificationLink,
} from '#tests/helpers/mail'

const email = 'forgetful@example.com'
const oldPassword = 'password'
const newPassword = 'kettle-Moss-4417'
const passwords = { password: newPassword, passwordConfirmation: newPassword }

const FORGOT = '/forgot-password'
const RESET = '/reset-password'
const SESSION = 'adonis-session'
const REMEMBER = 'remember_web'
const WRONG = 'Email or password is incorrect'
const CHANGED = 'Your password was changed. Sign in with the new one.'

const startAfresh = async () => {
  forgetMails()
  await limiter.clear(['memory'])
}

/** A test whose writes are all taken back */
function takenBack(group: Parameters<Parameters<typeof test.group>[1]>[0]) {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.teardown(() => resetLinksSettled())
}

const person = (fields: Parameters<typeof createPerson>[0] = {}) =>
  createPerson({ email, ...fields })

async function ask(address = email, visit: Browser = browser()) {
  await visit(FORGOT)
  const response = await visit(FORGOT, { email: address })
  await resetLinksSettled()

  return { visit, response }
}

/** Whether the page says that a link was asked for */
async function saysSent(visit: Browser) {
  const { props } = await inertiaPage(visit, FORGOT)
  return props.sent
}

/** The address that the page of the new password shows, or null for a dead link */
async function addressAt(visit: Browser) {
  const { props } = await inertiaPage(visit, RESET)
  return props.email
}

/** The only token there is */
const onlyToken = () => EmailToken.firstOrFail()

const usedAtOfToken = async () => {
  const { usedAt } = await onlyToken()
  return usedAt
}

const verifiedAt = async (user: User) => {
  const { emailVerifiedAt } = await userOf(user)
  return emailVerifiedAt
}

const userOf = ({ id }: User) => User.findOrFail(id)

const userAt = (address: string) => User.findByOrFail('email', address)

/** A browser that has asked for a link and opened it */
async function opened(address = email, visit: Browser = browser()) {
  await ask(address, visit)
  await visit(await resetLink(address))
  return visit
}

/** Opens a link and gives the address that its page is for, or null */
async function open(visit: Browser, link: string) {
  await visit(link)
  const { props } = await inertiaPage(visit, RESET)
  return props.email
}

async function signedIn(address = email, fields: { remember?: string; secret?: string } = {}) {
  const visit = browser()
  await visit('/login')
  const { secret = oldPassword, ...rest } = fields
  await visit('/login', { email: address, password: secret, ...rest })

  return visit
}

const isSignedIn = async (visit: Browser) => {
  const response = await visit('/notifications')
  await response.body?.cancel()
  return response.status === 200
}

function assertRedirect(assert: Assert, response: Response, to: string) {
  assert.include([302, 303], response.status)
  assert.equal(response.headers.get('location')?.replace(baseUrl(), ''), to)
}

const hasPassword = async (secret: string, address = email) => {
  const user = await User.findByOrFail('email', address)
  return hash.verify(user.password, secret)
}

const rememberTokens = (user: User) => db.from('remember_me_tokens').where('tokenable_id', user.id)

const sessionsOf = async (user: User) => {
  const sessions = await app.container.make(SessionCollection)
  return sessions.tagged(String(user.id))
}

const subscribe = (user: User) =>
  PushSubscription.create({
    userId: user.id,
    endpoint: `http://localhost:1/push/${user.id}`,
    p256Dh: 'key',
    auth: 'auth',
  })

/** What the app logs as errors, instead of printing it */
function capturedErrors(cleanup: (undo: () => void) => void) {
  const lines: unknown[] = []
  const { error } = logger
  logger.error = ((...line: unknown[]) => void lines.push(line)) as typeof error
  cleanup(() => void (logger.error = error))

  return lines
}

test.group('Forgetting a password', (group) => {
  takenBack(group)

  test('leads from the sign-in page through the mail to the new password', async ({ assert }) => {
    const user = await person()
    const visit = browser()
    const asking = await inertiaPage(visit, FORGOT)
    assert.equal(asking.component, 'auth/forgot_password')
    assert.isFalse(asking.props.sent)

    assertRedirect(assert, await visit(FORGOT, { email: ' Forgetful@EXAMPLE.com ' }), FORGOT)
    assert.isTrue(await saysSent(visit))
    // Said once
    assert.isFalse(await saysSent(visit))

    assertRedirect(assert, await visit(await resetLink(email)), RESET)
    const page = await inertiaPage(visit, RESET)
    assert.equal(page.component, 'auth/reset_password')
    assert.equal(page.props.email, email)
    assert.isTrue(await hasPassword(oldPassword))

    assertRedirect(assert, await visit(RESET, passwords), '/login')
    const login = await inertiaPage(visit, '/login')
    assert.equal(login.flash?.success, CHANGED)
    // Not signed in by it
    assert.isFalse(await isSignedIn(visit))
    assert.isTrue(await hasPassword(newPassword))
    const after = await User.findOrFail(user.id)
    assert.equal(after.emailVerifiedAt!.toMillis(), user.emailVerifiedAt!.toMillis())

    await visit('/login')
    assertRedirect(assert, await visit('/login', { email, password: newPassword }), '/dashboard')
  })

  test('sends a mail in two parts, with a link of our own and no name', async ({ assert }) => {
    await person({ fullName: 'Eve evil.test <a href="https://evil.example">x</a>' })
    await ask()

    const [message, ...others] = await resetMails(email)
    assert.lengthOf(others, 0)
    assert.deepEqual(message.to, [email])
    assert.deepEqual(Object.keys(message.headers!), ['Auto-Submitted'])
    assert.notInclude(JSON.stringify(message), 'evil')
    for (const part of [message.text, message.html].map(String)) {
      const links = part.match(/https?:\/\/[^\s"<]+/g) ?? []
      assert.isAbove(links.length, 1)
      for (const link of links) assert.isTrue(link.startsWith('https://meowth.example.com/'), link)
      assert.include(part.replace(/\s+/g, ' '), 'works once, for 1 hour.')
      assert.include(part, 'If you did not ask for this')
    }

    const stored = await EmailToken.findByOrFail('purpose', 'reset_password')
    assert.approximately(stored.expiresAt.diff(DateTime.now(), 'minutes').minutes, 60, 0.5)
  })

  test('answers alike for a known, an unknown and an unconfirmed address', async ({ assert }) => {
    await person()
    await createPerson({ email: 'waiting@example.com', emailVerifiedAt: null, household: null })
    const addresses = [email, 'nobody@example.com', 'waiting@example.com']

    const answers = []
    for (const address of addresses) {
      const visit = browser()
      await visit(FORGOT)
      const response = await visit(FORGOT, { email: address })
      const headers = comparableHeaders(response)
      delete headers['date']
      delete headers['x-request-id']
      // Their values are different for every visitor
      const cookies = response.headers
        .getSetCookie()
        .map((cookie) => cookie.split('=')[0])
        .sort()
      delete headers['set-cookie']
      const body = await response.text()
      const page = await inertiaPage(visit, FORGOT)
      answers.push({ status: response.status, headers, cookies, body, page })
    }

    assert.isTrue(answers[0].page.props.sent)
    assert.deepEqual(answers[1], answers[0])
    assert.deepEqual(answers[2], answers[0])

    assert.lengthOf(await resetMails(email), 1)
    assert.lengthOf(await resetMails('waiting@example.com'), 1)
    assert.lengthOf(await resetMails('nobody@example.com'), 0)
    assert.lengthOf(await EmailToken.all(), 2)
  })

  test('looks nothing up before it has answered', async ({ assert, cleanup }) => {
    await person()
    const { findBy } = User
    let lookUp!: () => void
    const waiting = new Promise<void>((resolve) => (lookUp = resolve))
    let asked = 0
    User.findBy = async function (this: typeof User, ...args: unknown[]) {
      asked++
      await waiting
      return findBy.apply(this, args as Parameters<typeof findBy>)
    } as typeof findBy
    cleanup(() => void delete (User as { findBy?: unknown }).findBy)

    const visit = browser()
    await visit(FORGOT)
    // Would not return if the request waited for the look-up
    assertRedirect(assert, await visit(FORGOT, { email }), FORGOT)
    assert.lengthOf(await EmailToken.all(), 0)

    lookUp()
    assert.lengthOf(await resetMails(email), 1)
    assert.equal(asked, 1)
  })

  test('does not wait for the mail server', async ({ assert, cleanup }) => {
    await person()
    let giveUp!: () => void
    sendMailsWith(
      () => new Promise((_, reject) => (giveUp = () => reject(new Error('Too slow')))),
      cleanup
    )
    capturedErrors(cleanup)

    const visit = browser()
    await visit(FORGOT)
    assertRedirect(assert, await visit(FORGOT, { email }), FORGOT)
    // Until the mail is on its way, then let it fail
    while (!giveUp) await new Promise((resolve) => setTimeout(resolve, 10))
    giveUp()
  })

  test('logs a failure without the address', async ({ assert, cleanup }) => {
    const lines = capturedErrors(cleanup)
    User.findBy = async () => {
      throw Object.assign(new Error(`select * from users where email = '${email}'`), {
        code: '57P01',
      })
    }
    cleanup(() => void delete (User as { findBy?: unknown }).findBy)

    const { response } = await ask()

    assertRedirect(assert, response, FORGOT)
    assert.lengthOf(lines, 1)
    // As a logger would see it, with the messages of errors, which JSON leaves out
    const log = inspect(lines, { depth: 10 })
    assert.include(log, '57P01')
    assert.notInclude(log, 'example.com')
  })

  test('refuses what is no email address', async ({ assert }) => {
    for (const address of ['', 'a@b', 'a@example.com\nBcc: b@example.com']) {
      const { visit, response } = await ask(address)
      assertRedirect(assert, response, FORGOT)
      const page = await inertiaPage(visit, FORGOT)
      assert.property(page.props.errors, 'email')
      assert.isFalse(page.props.sent)
    }
  })
})

test.group('The link to reset a password', (group) => {
  takenBack(group)

  test('leaves no trace of the token', async ({ assert }) => {
    await person()
    const { visit } = await ask()
    const link = await resetLink(email)
    const token = new URLSearchParams(link.split('?')[1]).get('token')!
    const stored = await EmailToken.firstOrFail()
    assert.notInclude(JSON.stringify(stored), token)

    const response = await visit(link)

    assertRedirect(assert, response, RESET)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const page = await visit(RESET)
    assert.equal(page.headers.get('cache-control'), 'no-store')
    const html = await page.text()
    assert.notInclude(html, token)
    assert.notInclude(html, stored.hash)
  })

  test('changes nothing when it is opened, also by a scanner', async ({ assert }) => {
    await person()
    const { visit } = await ask()
    const link = await resetLink(email)

    const scanner = browser()
    for (const method of ['GET', 'HEAD', 'GET']) await scanner(link, undefined, method)

    assert.equal(await open(visit, link), email)
    assert.isTrue(await hasPassword(oldPassword))
    assert.isNull(await usedAtOfToken())
  })

  test('does not work {problem}')
    .with([
      { problem: 'when it is made up', change: () => `${RESET}/link?token=made-up` },
      { problem: 'without a token', change: () => `${RESET}/link` },
      {
        problem: 'with a list of tokens',
        change: (link: string) => link.replace('token=', 'token[]='),
      },
      { problem: 'when it was changed', change: (link: string) => `${link}A` },
      {
        problem: 'when it is too old',
        change: async (link: string) => {
          await EmailToken.query().update({ expiresAt: DateTime.now().minus({ second: 1 }) })
          return link
        },
      },
      {
        problem: 'when it was used',
        change: async (link: string) => {
          await EmailToken.query().update({ usedAt: DateTime.now() })
          return link
        },
      },
      {
        problem: 'when a newer one was sent',
        change: async (link: string) => {
          await ask()
          return link
        },
      },
      {
        problem: 'when it is for confirming an address',
        change: async (link: string) => {
          await EmailToken.query().update({ purpose: 'verify_email' })
          return link
        },
      },
      {
        problem: 'when the address has changed since',
        change: async (link: string) => {
          await EmailToken.query().update({ email: 'before@example.com' })
          return link
        },
      },
    ])
    .run(async ({ assert }, { change }) => {
      const user = await person({ emailVerifiedAt: null, household: null })
      await ask()
      const link = await change(await resetLink(email))

      const visit = browser()
      assert.isNull(await open(visit, link))
      const page = await inertiaPage(visit, RESET)
      assert.notInclude(JSON.stringify(page), email)

      assertRedirect(assert, await visit(RESET, passwords), RESET)
      assert.isTrue(await hasPassword(oldPassword))
      // Nor is the address confirmed by it
      assert.isNull(await verifiedAt(user))
    })

  test('asks for one on a page that was not reached through a link', async ({ assert }) => {
    const visit = browser()
    const page = await inertiaPage(visit, RESET)

    assert.isNull(page.props.email)
    assertRedirect(assert, await visit(RESET, passwords), RESET)
  })

  test('is not one to confirm an address, nor the other way round', async ({ assert }) => {
    const visit = browser()
    await visit('/register')
    await visit('/register', {
      fullName: 'New',
      email,
      ...passwords,
    })
    const confirm = await verificationLink(email)
    const reset = await (async () => {
      await ask()
      return resetLink(email)
    })()
    const token = (link: string) => link.split('?')[1]

    assert.isNull(await open(browser(), `${RESET}/link?${token(confirm)}`))

    await visit(`/verify-email/link?${token(reset)}`)
    const page = await inertiaPage(visit, '/verify-email/confirm')
    assert.equal(page.props.state, 'invalid')
  })

  test('refuses {problem}, and stays')
    .with([
      { problem: 'a short password', fields: { password: 'short' }, field: 'password' },
      {
        problem: 'another password the second time',
        fields: { passwordConfirmation: 'something-else' },
        field: 'passwordConfirmation',
      },
    ])
    .run(async ({ assert }, { fields, field }) => {
      await person()
      const visit = await opened()

      const response = await visit(RESET, { ...passwords, ...fields })

      assertRedirect(assert, response, RESET)
      const page = await inertiaPage(visit, RESET)
      assert.property(page.props.errors, field)
      assert.equal(page.props.email, email)
      assert.notInclude(JSON.stringify(page), newPassword)
      assert.isTrue(await hasPassword(oldPassword))

      assertRedirect(assert, await visit(RESET, passwords), '/login')
      assert.isTrue(await hasPassword(newPassword))
    })

  test('works once', async ({ assert }) => {
    await person()
    const first = await opened()
    const second = browser()
    await second(await resetLink(email))

    assertRedirect(assert, await first(RESET, passwords), '/login')
    const other = { password: 'something-else', passwordConfirmation: 'something-else' }
    for (const visit of [first, second]) {
      await visit(RESET)
      assertRedirect(assert, await visit(RESET, other), RESET)
      assert.isNull(await addressAt(visit))
    }
    assert.isTrue(await hasPassword(newPassword))
    assert.isNull(await open(browser(), await resetLink(email)))
  })
})

test.group('Setting the new password', (group) => {
  takenBack(group)

  test('signs the person out everywhere and stops push', async ({ assert }) => {
    const user = await person()
    const other = await createPerson()
    const plain = await signedIn()
    const remembered = await signedIn(email, { remember: 'on' })
    const bystander = await signedIn(other.email, { remember: 'on' })
    await subscribe(user)
    await subscribe(other)
    let closed = false
    trackStream(await User.findOrFail(user.id), {
      destroy: () => (closed = true),
      once: () => {},
    } as never)

    const visit = await opened()
    assert.isTrue(await isSignedIn(plain))
    await visit(RESET, passwords)

    assert.isTrue(closed)
    assert.lengthOf(await sessionsOf(user), 0)
    assert.lengthOf(await rememberTokens(user), 0)
    assert.lengthOf(await PushSubscription.query().where('userId', user.id), 0)
    assert.isFalse(await isSignedIn(plain))
    remembered.cookies.delete(SESSION)
    assert.isFalse(await isSignedIn(remembered))

    // Nobody else's
    assert.isTrue(await isSignedIn(bystander))
    assert.lengthOf(await rememberTokens(other), 1)
    assert.lengthOf(await PushSubscription.query().where('userId', other.id), 1)
  })

  test('refuses old sessions, also when they cannot be destroyed', async ({ assert, cleanup }) => {
    const user = await person()
    const before = await signedIn(email, { remember: 'on' })
    const visit = await opened()
    const lines = capturedErrors(cleanup)
    const { destroy } = SessionCollection.prototype
    SessionCollection.prototype.destroy = async () => {
      throw new Error('Redis is away')
    }
    cleanup(() => void (SessionCollection.prototype.destroy = destroy))

    assertRedirect(assert, await visit(RESET, passwords), '/login')

    assert.isNotEmpty(await sessionsOf(user))
    assert.lengthOf(lines, 1)
    assert.include(JSON.stringify(lines), 'Could not end the sessions')
    assert.isFalse(await isSignedIn(before))
    assert.isFalse(before.cookies.has(REMEMBER))
  })

  test('leaves no session to a sign-in that it overtook', async ({ assert, cleanup }) => {
    const user = await person()
    const { verifyCredentials } = User
    User.verifyCredentials = async function (this: typeof User, ...args: [string, string]) {
      const found = await verifyCredentials.apply(this, args)
      // Between the check of the old password and the new session
      await resetPassword(await User.findOrFail(user.id), passwords)
      return found
    } as typeof verifyCredentials
    cleanup(() => void delete (User as { verifyCredentials?: unknown }).verifyCredentials)

    const visit = await signedIn(email, { remember: 'on' })

    assert.lengthOf(await rememberTokens(user), 0)
    assert.isFalse(visit.cookies.has(REMEMBER))
    assert.isFalse(await isSignedIn(visit))
  })

  test('confirms an address that was not confirmed, and takes it from a stranger', async ({
    assert,
  }) => {
    // Someone registers with the address of someone else
    const stranger = browser()
    await stranger('/register')
    await stranger('/register', {
      fullName: 'Stranger',
      email,
      password: 'strangers-own',
      passwordConfirmation: 'strangers-own',
    })
    const user = await User.findByOrFail('email', email)
    await stranger('/logout', {})
    await stranger('/login')
    await stranger('/login', { email, password: 'strangers-own', remember: 'on' })
    await subscribe(user)
    const confirm = await verificationLink(email)
    assert.lengthOf(await rememberTokens(user), 1)

    // The owner of the address
    const owner = await opened()
    await owner(RESET, passwords)

    const after = await User.findOrFail(user.id)
    assert.isNotNull(after.emailVerifiedAt)
    assert.lengthOf(await EmailToken.all(), 0)
    assert.lengthOf(await rememberTokens(user), 0)
    assert.lengthOf(await PushSubscription.all(), 0)
    assert.lengthOf(await sessionsOf(user), 0)
    assertRedirect(assert, await stranger('/dashboard'), '/login')

    await owner('/login', { email, password: newPassword })
    await owner(confirm)
    assertRedirect(assert, await owner('/verify-email/confirm'), '/dashboard')
  })

  test('on the server ends older links, but confirms nothing', async ({ assert }) => {
    const visit = browser()
    await visit('/register')
    await visit('/register', { fullName: 'New', email, ...passwords })
    await ask()
    const link = await resetLink(email)

    await resetPassword(await User.findByOrFail('email', email), {
      password: 'another-one',
      passwordConfirmation: 'another-one',
    })

    assert.isNull(await verifiedAt(await userAt(email)))
    assert.isNull(await open(browser(), link))
    const left = await EmailToken.all()
    assert.deepEqual(
      left.map((token) => token.purpose),
      ['verify_email']
    )
  })

  test('changes nothing at all when a part of it fails', async ({ assert }) => {
    const user = await person({ emailVerifiedAt: null, household: null })
    const before = await signedIn(email, { remember: 'on' })
    await subscribe(user)
    const visit = await opened()
    await db.rawQuery(`create function t_refuse() returns trigger language plpgsql
      as $$ begin raise exception 'refused by the test'; end $$`)
    // The last thing that happens, after the password
    await db.rawQuery(`create trigger t_refuse before delete on email_tokens
      for each row execute function t_refuse()`)

    const response = await visit(RESET, passwords)
    await response.body?.cancel()

    assert.equal(response.status, 500)
    const after = await User.findOrFail(user.id)
    assert.isNull(after.emailVerifiedAt)
    assert.isTrue(await hasPassword(oldPassword))
    assert.lengthOf(await rememberTokens(user), 1)
    assert.lengthOf(await PushSubscription.all(), 1)
    assert.lengthOf(await sessionsOf(user), 1)
    assert.isNull(await usedAtOfToken())
    assertRedirect(assert, await before('/dashboard'), '/verify-email')
  })

  test('is refused as an error when the session ended meanwhile', async ({ assert }) => {
    await person()
    const visit = await opened()
    visit.cookies.delete(SESSION)
    visit.cookies.delete('XSRF-TOKEN')

    const response = await visit(RESET, passwords)

    assertRedirect(assert, response, RESET)
    const shown = await visit(RESET)
    const page = readPage(await shown.text())!
    assert.property(page.props.errors, 'expired')
    assert.notInclude(JSON.stringify(page), newPassword)
    assert.isTrue(await hasPassword(oldPassword))
    // Opening the mail's link again is enough
    assert.equal(await open(visit, await resetLink(email)), email)
  })
})

test.group('Resetting while signed in', (group) => {
  takenBack(group)

  test('ends the session of the same person', async ({ assert }) => {
    const user = await person()
    const visit = await signedIn(email, { remember: 'on' })
    await opened(email, visit)
    assert.equal(await addressAt(visit), email)
    const before = visit.cookies.get(SESSION)

    assertRedirect(assert, await visit(RESET, passwords), '/login')

    assert.notEqual(visit.cookies.get(SESSION), before)
    assert.isFalse(visit.cookies.has(REMEMBER))
    const login = await inertiaPage(visit, '/login')
    assert.equal(login.flash?.success, CHANGED)
    assert.lengthOf(await sessionsOf(user), 0)
  })

  test('leaves someone else signed in', async ({ assert }) => {
    await person()
    const other = await createPerson()
    const visit = await signedIn(other.email, { remember: 'on' })
    await opened(email, visit)

    assertRedirect(assert, await visit(RESET, passwords), '/dashboard')

    assert.isTrue(await hasPassword(newPassword))
    assert.isTrue(await hasPassword(oldPassword, other.email))
    const page = await inertiaPage(visit, '/dashboard')
    assert.equal((page.props.user as { email: string }).email, other.email)
    assert.include(page.flash?.success, `still signed in as ${other.email}`)
    assert.lengthOf(await rememberTokens(other), 1)
  })

  test('works for someone who has not confirmed their address', async ({ assert }) => {
    await person({ emailVerifiedAt: null, household: null })
    const visit = await signedIn()

    const { component } = await inertiaPage(visit, FORGOT)
    assert.equal(component, 'auth/forgot_password')
    await opened(email, visit)
    assertRedirect(assert, await visit(RESET, passwords), '/login')
    await visit('/login', { email, password: newPassword })
    assert.isTrue(await isSignedIn(visit))
  })
})

test.group('Limits on forgotten passwords', (group) => {
  takenBack(group)

  const refusal = async (visit: Browser, path: string) => {
    const { props } = await inertiaPage(visit, path)
    return props.errors.form
  }

  /** The hourly count of an address starts again, as it would an hour later */
  const anHourLater = (address: string) =>
    limiter
      .use({ requests: RESET_MAILS_PER_HOUR, duration: '1 hour' })
      .delete(`reset_mail_hour:${createHash('sha256').update(address).digest('hex')}`)

  test('are the same for an address with an account and one without', async ({ assert }) => {
    await person()

    for (const address of [email, 'nobody@example.com']) {
      // However it is typed, and from wherever
      for (let i = 0; i < RESET_MAILS_PER_HOUR; i++) {
        await ask(i ? address.toUpperCase() : address, browser({ ip: `203.0.113.${i + 1}` }))
      }
      const { visit } = await ask(address)
      assert.equal(
        await refusal(visit, FORGOT),
        'Too many links were asked for, try again in 60 minutes'
      )
      assert.isFalse(await saysSent(visit))
    }
    assert.lengthOf(await resetMails(email), RESET_MAILS_PER_HOUR)
    // The refused one did not end the newest link
    assert.equal(await open(browser(), await resetLink(email)), email)
  })

  test('are also per day', async ({ assert }) => {
    await person()
    for (let i = 0; i < RESET_MAILS_PER_DAY; i++) {
      await ask()
      await anHourLater(email)
    }

    const { visit } = await ask()
    assert.equal(
      await refusal(visit, FORGOT),
      'Too many links were asked for, try again in 24 hours'
    )
    assert.lengthOf(await resetMails(email), RESET_MAILS_PER_DAY)
  })

  test('count the requests from one network', async ({ assert }) => {
    const ip = '203.0.113.31'
    for (let i = 0; i < RESET_MAILS_PER_IP; i++) {
      await ask(`nobody${i}@example.com`, browser({ ip }))
    }

    await person()
    const { visit } = await ask(email, browser({ ip }))
    assert.include(await refusal(visit, FORGOT), 'Too many links')
    assert.lengthOf(await resetMails(email), 0)
    // And nothing was counted against the address
    for (let i = 0; i < RESET_MAILS_PER_HOUR; i++) await ask(email)
    assert.lengthOf(await resetMails(email), RESET_MAILS_PER_HOUR)
  })

  test('count the attempts to set a password from one network', async ({ assert }) => {
    await person()
    const ip = '203.0.113.32'
    const guesser = browser({ ip })
    await guesser(RESET)
    for (let i = 0; i < RESETS_PER_IP; i++) await guesser(RESET, passwords)

    const visit = await opened(email, browser({ ip }))
    await visit(RESET, passwords)

    assert.equal(await refusal(visit, RESET), 'Too many attempts, try again in 60 minutes')
    assert.isTrue(await hasPassword(oldPassword))
  })

  test('let someone sign in again who was locked out, from where they reset', async ({
    assert,
  }) => {
    await person()
    const [here, there] = ['203.0.113.33', '203.0.113.34']
    const attempt = async (ip: string, secret: string) => {
      const visit = browser({ ip })
      await visit('/login')
      const response = await visit('/login', { email, password: secret })
      if (response.headers.get('location')?.endsWith('/dashboard')) return null
      return refusal(visit, '/login')
    }
    for (const ip of [here, there]) {
      for (let i = 0; i < FAILURES_PER_EMAIL_AND_IP; i++) {
        assert.equal(await attempt(ip, 'wrong-password'), WRONG)
      }
    }
    assert.include(await attempt(here, oldPassword), 'Too many attempts')

    const visit = await opened(email, browser({ ip: here }))
    await visit(RESET, passwords)

    assert.isNull(await attempt(here, newPassword))
    assert.include(await attempt(there, newPassword), 'Too many attempts')
  })
})

test.group('Password resets at once', (group) => {
  group.each.setup(() => startAfresh())
  group.each.teardown(async () => {
    await resetLinksSettled()
    const people = await User.query().where('email', email)
    await removePeople(...people.map(({ id }) => id))
  })

  test('with one link change the password once', async ({ assert }) => {
    await person({ household: null })
    await ask()
    const link = await resetLink(email)
    const choices = ['first-choice-81', 'second-choice-82', 'third-choice-83']
    const visits = []
    while (visits.length < choices.length) {
      const visit = browser()
      await visit(link)
      await visit(RESET)
      visits.push(visit)
    }

    const responses = await Promise.all(
      visits.map((visit, index) =>
        visit(RESET, { password: choices[index], passwordConfirmation: choices[index] })
      )
    )

    const targets = responses.map((one) => one.headers.get('location')?.replace(baseUrl(), ''))
    assert.sameMembers(targets, ['/login', RESET, RESET])
    assert.isTrue(await hasPassword(choices[targets.indexOf('/login')]))
  })

  test('requests for a link do not get past the limit', async ({ assert }) => {
    await person({ household: null })
    const visits = Array.from({ length: 8 }, () => browser())
    for (const visit of visits) await visit(FORGOT)

    await Promise.all(visits.map((visit) => visit(FORGOT, { email })))

    const links = await resetLinks(email)
    assert.lengthOf(links, RESET_MAILS_PER_HOUR)
    const works = []
    for (const link of links) works.push(await open(browser(), link))
    // Whichever was made last is the one that works
    assert.lengthOf(works.filter(Boolean), 1)
  })
})
