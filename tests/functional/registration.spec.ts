import User from '#models/user'
import Account from '#models/account'
import EmailToken from '#models/email_token'
import Household from '#models/household'
import PushSubscription from '#models/push_subscription'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import router from '@adonisjs/core/services/router'
import logger from '@adonisjs/core/services/logger'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { OPEN_TO_UNVERIFIED } from '#middleware/verified_email_middleware'
import { resetPassword } from '#services/auth/user_account_service'
import { REGISTRATIONS_PER_IP } from '#services/workflows/registration_service'
import { MAILS_PER_HOUR, MAILS_PER_IP } from '#services/auth/email_verification_service'
import { mailsSettled } from '#services/mail/mail_service'
import { baseUrl, browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createPerson, removePeople } from '#tests/helpers/households'
import {
  forgetMails,
  sendMailsWith,
  verificationLink,
  verificationLinks,
  verificationMails,
} from '#tests/helpers/mail'

const email = 'new@example.com'
const password = 'zorro-quilt-81'
const form = { fullName: 'New Person', email, password, passwordConfirmation: password }

const NOTICE = '/verify-email'
const CONFIRM = '/verify-email/confirm'
const TAKEN = 'An account with this email already exists'
const SESSION = 'adonis-session'

const startAfresh = () => {
  forgetMails()
  return limiter.clear(['memory'])
}

type Fields = Partial<typeof form>

async function register(fields: Fields = {}, options: { ip?: string } = {}) {
  const visit = browser(options)
  await visit('/register')
  const response = await visit('/register', { ...form, ...fields })

  return { visit, response }
}

async function signedIn(person: User, secret = 'password') {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: secret })

  return visit
}

function assertRedirect(assert: Assert, response: Response, to: string) {
  assert.include([302, 303], response.status)
  assert.equal(response.headers.get('location')?.replace(baseUrl(), ''), to)
}

/** Follows redirects to the page they end at */
async function land(visit: Browser, response: Response) {
  let path = ''
  let next: Response = response
  while (next.headers.get('location')) {
    path = next.headers.get('location')!.replace(baseUrl(), '')
    next = await visit(path)
  }
  // Pages are read again: what a session says once was said just now
  return path
}

const errorsAt = async (visit: Browser, path: string) => {
  const { props } = await inertiaPage(visit, path)
  return props.errors
}

const isVerified = async (address = email) => {
  const user = await User.findByOrFail('email', address)
  return user.emailVerifiedAt !== null
}

test.group('Registering', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.teardown(() => mailsSettled())

  test('leads through the mail to a household', async ({ assert }) => {
    const { visit, response } = await register({ email: ' New@Example.COM ' })
    assertRedirect(assert, response, NOTICE)
    const notice = await inertiaPage(visit, NOTICE)
    assert.equal(notice.component, 'auth/verify_email')
    assert.equal((notice.props.user as { email: string }).email, email)
    assert.isFalse(await isVerified())

    const link = await verificationLink(email)
    assertRedirect(assert, await visit(link), CONFIRM)
    const page = await inertiaPage(visit, CONFIRM)
    assert.equal(page.props.state, 'ready')
    // Opening it is not enough
    assert.isFalse(await isVerified())

    assertRedirect(assert, await visit(CONFIRM, {}), '/dashboard')
    assert.isTrue(await isVerified())
    assertRedirect(assert, await visit('/dashboard'), '/households/create')
    const create = await inertiaPage(visit, '/households/create')
    assert.equal(create.flash?.success, 'Your email address is confirmed')

    assertRedirect(assert, await visit('/households', { name: 'Home' }), '/dashboard')
    const user = await User.findByOrFail('email', email)
    const household = await Household.findByOrFail('ownerId', user.id)
    assert.equal(user.currentHouseholdId, household.id)
    assert.lengthOf(await Account.query().where('userId', user.id), 1)
  })

  test('starts a new session, which a password reset ends', async ({ assert }) => {
    const visit = browser()
    await visit('/register')
    const before = visit.cookies.get(SESSION)
    await visit('/register', form)

    assert.notEqual(visit.cookies.get(SESSION), before)
    const user = await User.findByOrFail('email', email)
    await resetPassword(user, { password: 'another-one', passwordConfirmation: 'another-one' })
    assertRedirect(assert, await visit(NOTICE), '/login')
  })

  test('says that an address is taken, in any case, and nothing more', async ({ assert }) => {
    await createPerson({ email: 'verified@example.com' })
    await createPerson({ email: 'waiting@example.com', emailVerifiedAt: null, household: null })

    for (const taken of ['verified@example.com', 'Waiting@Example.com']) {
      const { visit } = await register({ email: taken })
      const page = await inertiaPage(visit, '/register')
      assert.deepEqual(page.props.errors, { email: TAKEN })
      assert.isUndefined(page.props.user)
      assert.lengthOf(await verificationMails(taken.toLowerCase()), 0)
    }
  })

  test('refuses {problem}')
    .with([
      { problem: 'no name', fields: { fullName: ' ' }, field: 'fullName' },
      { problem: 'a bad email', fields: { email: 'a@b' }, field: 'email' },
      {
        problem: 'a line break in the email',
        fields: { email: 'new@example.com\nBcc: other@example.com' },
        field: 'email',
      },
      { problem: 'a short password', fields: { password: 'short' }, field: 'password' },
      {
        problem: 'another password the second time',
        fields: { passwordConfirmation: 'something-else' },
        field: 'passwordConfirmation',
      },
    ])
    .run(async ({ assert }, { fields, field }) => {
      const { visit, response } = await register(fields)

      assertRedirect(assert, response, '/register')
      const page = await inertiaPage(visit, '/register')
      assert.property(page.props.errors, field)
      assert.lengthOf(await User.all(), 0)
      // Nothing that was typed goes around, least of all the passwords
      assert.notInclude(JSON.stringify(page), password)
    })

  test('sends a mail in two parts, with a link of our own', async ({ assert }) => {
    // The Host header is the test server's, and the link is not
    await register()
    const [message, ...others] = await verificationMails(email)

    assert.lengthOf(others, 0)
    assert.deepEqual(message.to, [email])
    assert.deepEqual(message.from, { address: 'meowth@example.com', name: 'Meowth' })
    for (const part of [message.text, message.html].map(String)) {
      const links = part.match(/https?:\/\/[^\s"<]+/g) ?? []
      assert.isAbove(links.length, 1)
      for (const link of links) assert.isTrue(link.startsWith('https://meowth.example.com/'), link)
      assert.include(part, email)
      assert.include(part, 'If it was not you')
      assert.include(part.replace(/\s+/g, ' '), 'works once, for 24 hours')
    }
  })

  test('puts nothing of the name in the mail', async ({ assert }) => {
    const fullName =
      'Eve</p><a href="https://evil.example">x</a>\r\nBcc: other@example.com evil.test'
    const { response } = await register({ fullName })
    assertRedirect(assert, response, NOTICE)

    const [message] = await verificationMails(email)
    const all = JSON.stringify(message)
    for (const typed of ['Eve', 'evil', 'Bcc', 'other@']) assert.notInclude(all, typed)
    assert.deepEqual(Object.keys(message.headers!), ['Auto-Submitted'])
  })

  test('escapes the address, which can have such letters too', async ({ assert }) => {
    const odd = "o'neil&sons@example.com"
    await register({ email: odd })

    const [message] = await verificationMails(odd)
    assert.include(String(message.text), odd)
    assert.notInclude(String(message.html), odd)
    assert.include(String(message.html), '&amp;sons@example.com')
  })

  test('works while the mail server is down, and says nothing secret in the log', async ({
    assert,
    cleanup,
  }) => {
    const lines = capturedErrors(cleanup)
    const sent: string[] = []
    sendMailsWith(async () => {
      const { hash } = await EmailToken.firstOrFail()
      sent.push(hash)
      const response = `550 <${email}> has no mailbox here`
      throw Object.assign(new Error(response), {
        code: 'EENVELOPE',
        responseCode: 550,
        response,
        rejected: [email],
      })
    }, cleanup)

    const { visit, response } = await register()
    await mailsSettled()

    assertRedirect(assert, response, NOTICE)
    const { component } = await inertiaPage(visit, NOTICE)
    assert.equal(component, 'auth/verify_email')
    assertRedirect(assert, await visit(NOTICE, {}), NOTICE)
    await mailsSettled()

    assert.lengthOf(sent, 2)
    assert.lengthOf(lines, 2)
    const log = JSON.stringify(lines)
    assert.include(log, 'EENVELOPE')
    for (const secret of ['example.com', 'token', 'verify-email', ...sent]) {
      assert.notInclude(log, secret)
    }
  })

  test('does not wait for a mail server that never answers', async ({ assert, cleanup }) => {
    let giveUp!: () => void
    sendMailsWith(
      () => new Promise((_, reject) => (giveUp = () => reject(new Error('Too slow')))),
      cleanup
    )
    capturedErrors(cleanup)

    // This would not return if the request waited
    const { response } = await register()
    assertRedirect(assert, response, NOTICE)
    giveUp()
  })

  test('is for guests', async ({ assert }) => {
    const visit = await signedIn(await createPerson())

    assertRedirect(assert, await visit('/register'), '/dashboard')
    assertRedirect(assert, await visit('/register', form), '/dashboard')
    assert.isNull(await User.findBy('email', email))
  })
})

/** What the app logs as errors, instead of printing it */
function capturedErrors(cleanup: (undo: () => void) => void) {
  const lines: unknown[] = []
  const { error } = logger
  logger.error = ((...line: unknown[]) => void lines.push(line)) as typeof error
  cleanup(() => void (logger.error = error))

  return lines
}

test.group('Two at once', (group) => {
  group.each.setup(() => startAfresh())
  group.each.teardown(async () => {
    await mailsSettled()
    const people = await User.query().where('email', email)
    await removePeople(...people.map(({ id }) => id))
  })

  test('registrations with one address give one account', async ({ assert }) => {
    const visits = [browser(), browser(), browser()]
    for (const visit of visits) await visit('/register')

    const addresses = [email, email.toUpperCase(), email]
    const responses = await Promise.all(
      visits.map((visit, index) => visit('/register', { ...form, email: addresses[index] }))
    )

    const targets = responses.map((one) => one.headers.get('location')?.replace(baseUrl(), ''))
    assert.sameMembers(targets, [NOTICE, '/register', '/register'])
    for (const [index, visit] of visits.entries()) {
      if (targets[index] === NOTICE) continue
      assert.deepEqual(await errorsAt(visit, '/register'), { email: TAKEN })
    }
    assert.lengthOf(await User.query().where('email', email), 1)
    assert.lengthOf(await verificationMails(email), 1)
  })

  test('requests for a mail do not get past the limit', async ({ assert }) => {
    const { visit } = await register()

    await Promise.all(Array.from({ length: 8 }, () => visit(NOTICE, {})))

    // One of them was sent on registering
    assert.lengthOf(await verificationMails(email), MAILS_PER_HOUR)
    // Whichever came last is the one that works
    const works = []
    for (const link of await verificationLinks(email)) {
      await visit(link)
      const { props } = await inertiaPage(visit, CONFIRM)
      works.push(props.state)
    }
    assert.sameMembers(works, ['ready', 'invalid', 'invalid'])
  })

  test('confirmations with one link succeed, and count once', async ({ assert }) => {
    const { visit } = await register()
    await visit(await verificationLink(email))

    const responses = await Promise.all([visit(CONFIRM, {}), visit(CONFIRM, {})])

    const targets = responses.map((one) => one.headers.get('location')?.replace(baseUrl(), ''))
    // The one that was late goes on from there, as the address is confirmed by now
    assert.sameMembers(targets, ['/dashboard', CONFIRM])
    assertRedirect(assert, await visit(CONFIRM), '/dashboard')
    assert.isTrue(await isVerified())
  })
})

test.group('The link in the mail', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.teardown(() => mailsSettled())

  /** Opens a link and gives the state of the page it leads to */
  async function open(visit: Browser, link: string) {
    await visit(link)
    const { props } = await inertiaPage(visit, CONFIRM)
    return props.state
  }

  test('leaves no trace of the token', async ({ assert }) => {
    const { visit } = await register()
    const link = await verificationLink(email)
    const token = new URLSearchParams(link.split('?')[1]).get('token')!
    // 256 bits, and only their hash is stored
    assert.equal(Buffer.from(token, 'base64url').length, 32)
    const stored = await EmailToken.firstOrFail()
    assert.notInclude(JSON.stringify(stored), token)

    const response = await visit(link)

    assertRedirect(assert, response, CONFIRM)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const page = await visit(CONFIRM)
    assert.equal(page.headers.get('cache-control'), 'no-store')
    const html = await page.text()
    assert.notInclude(html, token)
    assert.notInclude(html, stored.hash)
  })

  test('is not used up by opening it, also with HEAD', async ({ assert }) => {
    const { visit } = await register()
    const link = await verificationLink(email)

    const scanner = browser()
    for (const method of ['GET', 'HEAD', 'GET']) await scanner(link, undefined, method)
    await scanner(CONFIRM)

    assert.equal(await open(visit, link), 'ready')
    assert.isFalse(await isVerified())
  })

  test('does not work {problem}')
    .with([
      { problem: 'when it is made up', change: () => '/verify-email/link?token=made-up' },
      { problem: 'without a token', change: () => '/verify-email/link' },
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
        problem: 'when it is for something else',
        change: async (link: string) => {
          await EmailToken.query().update({ purpose: 'reset_password' })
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
      const { visit } = await register()
      const link = await change(await verificationLink(email))

      assert.equal(await open(visit, link), 'invalid')
      assertRedirect(assert, await visit(CONFIRM, {}), CONFIRM)
      assert.isFalse(await isVerified())

      // The page offers a new one, which works
      assertRedirect(assert, await visit(NOTICE, {}, 'POST', CONFIRM), NOTICE)
      assert.equal(await open(visit, await verificationLink(email)), 'ready')
      await visit(CONFIRM, {})
      assert.isTrue(await isVerified())
    })

  test('stops working when a new one is asked for', async ({ assert }) => {
    const { visit } = await register()
    const first = await verificationLink(email)
    await visit(NOTICE, {})
    const second = await verificationLink(email)

    assert.notEqual(first, second)
    assert.equal(await open(visit, first), 'invalid')
    assert.equal(await open(visit, second), 'ready')
    assert.lengthOf(await EmailToken.all(), 1)
  })

  test('asks to sign in first, and comes back to it', async ({ assert }) => {
    await register()
    const link = await verificationLink(email)
    const visit = browser()

    assert.equal(await land(visit, await visit(link)), '/login')
    const { props } = await inertiaPage(visit, '/login')
    assert.isTrue(props.confirmsEmail)

    // A wrong password does not lose it, and nobody but the server names the page
    await visit('/login', { email, password: 'wrong-password' })
    const target = '/login?return_to=https://evil.example&next=//evil.example'
    const response = await visit(target, { email, password })
    assert.isTrue(response.headers.get('location')?.startsWith(CONFIRM))
    const page = await inertiaPage(visit, CONFIRM)
    assert.equal(page.props.state, 'ready')
    await visit(CONFIRM, {})
    assert.isTrue(await isVerified())

    // Only once
    await visit('/logout', {})
    const login = await inertiaPage(visit, '/login')
    assert.isFalse(login.props.confirmsEmail)
    assertRedirect(assert, await visit('/login', { email, password }), '/dashboard')
  })

  test('does not make the account of a stranger trusted', async ({ assert }) => {
    // Someone registers with the address of someone else, who gets the mail and
    // opens the link, signed in to their own account or signed out
    const { visit: stranger } = await register({ email: 'victim@example.com' })
    const link = await verificationLink('victim@example.com')

    const signedOut = browser()
    assert.equal(await land(signedOut, await signedOut(link)), '/login')
    assertRedirect(assert, await signedOut(CONFIRM, {}), '/login')
    assert.isFalse(await isVerified('victim@example.com'))

    const owner = await createPerson({ email: 'victim+own@example.com' })
    const waiting = await createPerson({
      email: 'other@example.com',
      emailVerifiedAt: null,
      household: null,
    })
    for (const person of [owner, waiting]) {
      const visit = await signedIn(person)
      assert.equal(await open(visit, link), 'someone_else')
      const page = await inertiaPage(visit, CONFIRM)
      assert.notInclude(JSON.stringify(page.props), 'victim@example.com')
      await visit(CONFIRM, {})
      assert.isFalse(await isVerified('victim@example.com'))

      // They can log out, and come back as the one it is for
      assertRedirect(assert, await visit('/logout', {}), '/login')
      assertRedirect(
        assert,
        await visit('/login', { email: 'victim@example.com', password }),
        CONFIRM
      )
    }
    assert.isFalse(await isVerified('other@example.com'))
    assertRedirect(assert, await stranger('/dashboard'), NOTICE)
  })

  test('just sends someone on who has confirmed already', async ({ assert }) => {
    const { visit } = await register()
    const link = await verificationLink(email)
    await open(visit, link)
    await visit(CONFIRM, {})

    assertRedirect(assert, await visit(link), CONFIRM)
    assertRedirect(assert, await visit(CONFIRM), '/dashboard')
    assertRedirect(assert, await visit(NOTICE), '/dashboard')
    assertRedirect(assert, await visit(NOTICE, {}), '/dashboard')
    assert.lengthOf(await verificationMails(email), 1)
  })
})

test.group('Someone who has not confirmed their address', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.teardown(() => mailsSettled())

  /** Every route but the few that are open to them, with something for each parameter */
  const closedRoutes = () =>
    Object.values(router.toJSON())
      .flat()
      .filter(({ name }) => !name || !OPEN_TO_UNVERIFIED.includes(name))
      .flatMap(({ methods, pattern }) =>
        methods.map((method) => ({ method, path: pattern.replace(/:\w+/g, '1') }))
      )

  const requests = [
    { kind: 'a page visit', accept: 'text/html,application/xhtml+xml,*/*;q=0.8', refusal: 302 },
    {
      kind: 'an Inertia request',
      accept: 'text/html, application/xhtml+xml',
      headers: { 'x-inertia': 'true', 'x-requested-with': 'XMLHttpRequest' },
      refusal: 302,
    },
    { kind: 'a script', accept: 'application/json', refusal: 403 },
    { kind: 'a live stream', accept: 'text/event-stream', refusal: 403 },
  ]

  test('gets nowhere else: {kind}')
    .with(requests)
    .run(async ({ assert }, { accept, headers, refusal }) => {
      const { visit } = await register()
      const routes = closedRoutes()
      assert.isAbove(routes.length, 60)
      const problems: string[] = []
      const { version } = await inertiaPage(visit, NOTICE)

      for (const { method, path } of routes) {
        const body = ['GET', 'HEAD'].includes(method) ? undefined : { name: 'Mine', uid: 'screen' }
        const response = await visit(path, body, method, NOTICE, {
          accept,
          'x-inertia-version': version,
          ...headers,
        })
        const target = response.headers.get('location')
        const quiet = path.startsWith('/__transmit/') || path === '/notifications/unread'
        const refused =
          refusal === 403 || quiet
            ? response.status === 403
            : [302, 303].includes(response.status) && target === NOTICE
        if (!refused) problems.push(`${method} ${path}: ${response.status} ${target}`)
        await response.body?.cancel()
      }

      assert.deepEqual(problems, [])
      assert.lengthOf(await Household.all(), 0)
      assert.lengthOf(await PushSubscription.all(), 0)
    })

  test('gets no menu, stream or data on the pages that are open', async ({ assert }) => {
    const { visit } = await register()

    const { props } = await inertiaPage(visit, NOTICE)
    for (const name of ['householdId', 'households', 'entryForm', 'push', 'unreadNotifications']) {
      assert.notProperty(props, name)
    }
  })

  test('is still asked after signing in again, and can log out', async ({ assert }) => {
    const { visit } = await register()
    assertRedirect(assert, await visit('/logout', {}), '/login')

    await visit('/login')
    const response = await visit('/login', { email, password, remember: 'true' })
    assert.equal(await land(visit, response), NOTICE)

    // Also when "Remember me" signs them in
    visit.cookies.delete(SESSION)
    assertRedirect(assert, await visit('/accounts?q=1'), NOTICE)
  })
})

/** Each test appears as its own client address */
test.group('Registration and mail limits', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.teardown(async () => {
    await mailsSettled()
    await limiter.clear(['memory'])
  })

  const LOCKED = 'Too many attempts, try again in 60 minutes'

  test('stop registrations from one address, taken emails included', async ({ assert }) => {
    const ip = '203.0.113.21'
    await createPerson({ email: 'taken@example.com' })
    // Mistakes in the form do not count
    for (let i = 0; i < 3; i++) await register({ password: 'short' }, { ip })
    for (let i = 0; i < REGISTRATIONS_PER_IP; i++) {
      await register({ email: i % 2 ? `new${i}@example.com` : 'taken@example.com' }, { ip })
    }

    for (const address of ['last@example.com', 'taken@example.com']) {
      const { visit } = await register({ email: address }, { ip })
      assert.deepEqual(await errorsAt(visit, '/register'), { form: LOCKED })
    }
    assert.isNull(await User.findBy('email', 'last@example.com'))
    // From somewhere else it still works
    await register({ email: 'last@example.com' }, { ip: '203.0.113.22' })
    assert.isNotNull(await User.findBy('email', 'last@example.com'))
  })

  test('take a whole IPv6 network for one address', async ({ assert }) => {
    for (let i = 0; i < REGISTRATIONS_PER_IP; i++) {
      await register({ email: `new${i}@example.com` }, { ip: `2001:db8:1:2:${i + 1}::7` })
    }

    const { visit } = await register({}, { ip: '2001:db8:1:2:ffff::1' })
    assert.deepEqual(await errorsAt(visit, '/register'), { form: LOCKED })
    const { response } = await register({}, { ip: '2001:db8:1:3::1' })
    assertRedirect(assert, response, NOTICE)
  })

  test('stop mails to one person, and say when to ask again', async ({ assert }) => {
    const { visit } = await register()
    // The first was sent on registering
    for (let i = 1; i < MAILS_PER_HOUR; i++) await visit(NOTICE, {})
    assert.lengthOf(await verificationMails(email), MAILS_PER_HOUR)

    // From another address as well
    const other = browser({ ip: '203.0.113.23' })
    await other('/login')
    await other('/login', { email, password })
    assertRedirect(assert, await other(NOTICE, {}), NOTICE)
    assert.deepEqual(await errorsAt(other, NOTICE), {
      form: 'Too many mails were asked for, try again in 60 minutes',
    })
    assert.lengthOf(await verificationMails(email), MAILS_PER_HOUR)

    // The refused ones did not end the newest link
    await visit(await verificationLink(email))
    await visit(CONFIRM, {})
    assert.isTrue(await isVerified())
  })

  test('stop mails from one address, but not the registration', async ({ assert }) => {
    const ip = '203.0.113.24'
    for (let i = 0; i < 7; i++) {
      const { visit } = await register({ email: `new${i}@example.com` }, { ip })
      for (let j = 1; j < MAILS_PER_HOUR; j++) await visit(NOTICE, {})
    }
    const people = await User.all()
    const mails = await Promise.all(people.map((person) => verificationMails(person.email)))
    assert.lengthOf(mails.flat(), MAILS_PER_IP)

    const { visit, response } = await register({}, { ip })
    assertRedirect(assert, response, NOTICE)
    const page = await inertiaPage(visit, NOTICE)
    assert.equal(page.flash?.warning, 'No mail was sent yet. Ask for one in 60 minutes.')
    assert.lengthOf(await verificationMails(email), 0)
  })
})
