import User from '#models/user'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import { resetPassword } from '#services/auth/user_account_service'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createPerson, removePeople } from '#tests/helpers/households'

const email = 'auth@example.com'
const password = 'secret-password'
const INCORRECT = 'Email or password is incorrect'
const LOCKED = 'Too many attempts, try again in 15 minutes'
const REMEMBER = 'remember_web'
const SESSION = 'adonis-session'

async function openLogin(ip?: string) {
  const visit = browser({ ip })
  await visit('/login')
  return visit
}

function signIn(visit: Browser, fields: Record<string, string> = {}) {
  return visit('/login', { email, password, ...fields })
}

/** The error shown in the form after a refused attempt */
async function formError(visit: Browser, fields: Record<string, string>) {
  const response = await signIn(visit, fields)
  if (response.headers.get('location')?.endsWith('/dashboard')) return null

  const { props } = await inertiaPage(visit, '/login')
  return props.errors.form
}

async function rememberTokens(user: User) {
  return db.from('remember_me_tokens').where('tokenable_id', user.id)
}

async function isSignedIn(visit: Browser) {
  const { status } = await visit('/dashboard')
  return status === 200
}

test.group('Signup', () => {
  test('does not exist', async ({ assert }) => {
    const visit = browser()
    const page = await visit('/signup')
    const submission = await visit('/signup', { email, password })

    assert.equal(page.status, 404)
    assert.equal(submission.status, 404)
  })
})

test.group('Login', (group) => {
  let user: User

  group.each.setup(async () => {
    await limiter.clear(['memory'])
    user = await createPerson({ fullName: 'Auth Test', email, password })

    return async () => {
      await removePeople(user.id)
      await limiter.clear(['memory'])
    }
  })

  test('signs in under a new session id', async ({ assert }) => {
    const visit = await openLogin()
    const before = visit.cookies.get(SESSION)

    const response = await signIn(visit)

    assert.equal(response.headers.get('location'), '/dashboard')
    assert.notEqual(visit.cookies.get(SESSION), before)
    assert.isTrue(await isSignedIn(visit))

    const cookie = visit.setCookie(SESSION) ?? ''
    assert.match(cookie, /HttpOnly/i)
    assert.match(cookie, /SameSite=Lax/i)
  })

  test('accepts the email in any case and with spaces around it', async ({ assert }) => {
    const visit = await openLogin()
    await signIn(visit, { email: '  AUTH@Example.COM ' })

    assert.isTrue(await isSignedIn(visit))
  })

  test('refuses a wrong password and an unknown email alike', async ({ assert }) => {
    const visit = await openLogin()

    assert.equal(await formError(visit, { password: 'wrong-password' }), INCORRECT)
    assert.equal(await formError(visit, { email: 'nobody@example.com' }), INCORRECT)
    assert.isFalse(await isSignedIn(visit))
  })

  test('keeps the email, not the password, and shows no toast', async ({ assert }) => {
    const visit = await openLogin()
    await signIn(visit, { password: 'wrong-password' })
    const page = await inertiaPage(visit, '/login')

    assert.notInclude(JSON.stringify(page), 'wrong-password')
    assert.isUndefined(page.flash?.error)
  })

  test('sets no remember cookie unless ticked', async ({ assert }) => {
    const visit = await openLogin()
    await signIn(visit)

    assert.isFalse(visit.cookies.has(REMEMBER))
    assert.lengthOf(await rememberTokens(user), 0)

    visit.cookies.delete(SESSION)
    assert.isFalse(await isSignedIn(visit))
  })

  test('remembers the person for 30 days when ticked', async ({ assert }) => {
    const visit = await openLogin()
    await signIn(visit, { remember: 'on' })

    const cookie = visit.setCookie(REMEMBER) ?? ''
    assert.match(cookie, /Max-Age=2592000/i)
    assert.match(cookie, /HttpOnly/i)
    assert.match(cookie, /SameSite=Lax/i)
    assert.lengthOf(await rememberTokens(user), 1)

    visit.cookies.delete(SESSION)
    assert.isTrue(await isSignedIn(visit))
    assert.isTrue(visit.cookies.has(SESSION))
  })

  test("logging out deletes this device's token only", async ({ assert }) => {
    const phone = await openLogin()
    const laptop = await openLogin()
    await signIn(phone, { remember: 'on' })
    await signIn(laptop, { remember: 'on' })
    const remembered = phone.cookies.get(REMEMBER)!

    await phone('/logout', {})

    assert.isFalse(phone.cookies.has(REMEMBER))
    assert.lengthOf(await rememberTokens(user), 1)
    phone.cookies.set(REMEMBER, remembered)
    phone.cookies.delete(SESSION)
    assert.isFalse(await isSignedIn(phone))

    laptop.cookies.delete(SESSION)
    assert.isTrue(await isSignedIn(laptop))
  })

  test('resetting the password signs out every device', async ({ assert }) => {
    const plain = await openLogin()
    const remembered = await openLogin()
    const restored = await openLogin()
    await signIn(plain)
    await signIn(remembered, { remember: 'on' })
    await signIn(restored, { remember: 'on' })

    // A session started by the remember cookie has to end too
    restored.cookies.delete(SESSION)
    assert.isTrue(await isSignedIn(restored))
    restored.cookies.delete(REMEMBER)

    await resetPassword(user, {
      password: 'another-password',
      passwordConfirmation: 'another-password',
    })

    assert.lengthOf(await rememberTokens(user), 0)
    assert.isFalse(await isSignedIn(plain))
    assert.isFalse(await isSignedIn(remembered))
    assert.isFalse(await isSignedIn(restored))

    assert.equal(await formError(await openLogin(), {}), INCORRECT)
    assert.isNull(await formError(await openLogin(), { password: 'another-password' }))
  })
})

test.group('A form sent after the session ended', (group) => {
  let user: User

  group.each.setup(async () => {
    await limiter.clear(['memory'])
    user = await createPerson({ fullName: 'Expired Test', email, password })

    return async () => {
      await removePeople(user.id)
      await limiter.clear(['memory'])
    }
  })

  for (const method of ['POST', 'PUT', 'DELETE']) {
    test(`${method} is refused as an error, and works when sent again`, async ({ assert }) => {
      const visit = await openLogin()
      await signIn(visit, { remember: 'on' })
      visit.cookies.delete(SESSION)
      visit.cookies.delete('XSRF-TOKEN')

      const path = method === 'POST' ? '/transactions' : '/transactions/1'
      const from = '/transactions?type=expense'
      const refused = await visit(path, {}, method, from)

      // Back to the same list, filters included
      assert.include([302, 303], refused.status)
      assert.isTrue(refused.headers.get('location')?.endsWith(from))

      // Without an entry in "errors" the browser would close the form
      const page = await inertiaPage(visit, from)
      assert.property(page.props.errors, 'expired')
      assert.match(page.flash?.error ?? '', /nothing was saved/)

      // The page brought a new token, so now the request itself is answered
      const again = await visit(path, {}, method, from)
      assert.notEqual(again.status, 403)
      const { props } = await inertiaPage(visit, from)
      assert.notProperty(props.errors, 'expired')
    })
  }
})

/**
 * Each test appears as its own client address.
 */
test.group('Login rate limit', (group) => {
  let user: User

  group.each.setup(async () => {
    await limiter.clear(['memory'])
    user = await createPerson({ fullName: 'Limit Test', email, password })

    return async () => {
      await removePeople(user.id)
      await limiter.clear(['memory'])
    }
  })

  async function fail(visit: Browser, times: number, fields: Record<string, string> = {}) {
    const messages = []
    for (let i = 0; i < times; i++) {
      messages.push(await formError(visit, { password: 'wrong-password', ...fields }))
    }
    return messages
  }

  test('locks an email and address after 5 failures', async ({ assert }) => {
    const visit = await openLogin('203.0.113.1')
    assert.deepEqual(await fail(visit, 5), Array(5).fill(INCORRECT))

    assert.equal(await formError(visit, {}), LOCKED)
    assert.isFalse(await isSignedIn(visit))

    // The same account from somewhere else is not locked
    assert.isNull(await formError(await openLogin('203.0.113.2'), {}))
  })

  test('locks an unknown email the same way', async ({ assert }) => {
    const visit = await openLogin('203.0.113.3')
    const unknown = { email: 'nobody@example.com' }

    assert.deepEqual(await fail(visit, 6, unknown), [...Array(5).fill(INCORRECT), LOCKED])
  })

  test('forgets earlier failures after a success', async ({ assert }) => {
    const visit = await openLogin('203.0.113.4')
    await fail(visit, 4)
    assert.isNull(await formError(visit, {}))
    await visit('/logout', {})

    assert.deepEqual(await fail(visit, 5), Array(5).fill(INCORRECT))
  })

  test('locks an address after 20 failures across emails', async ({ assert }) => {
    const visit = await openLogin('203.0.113.5')

    // Successful sign-ins do not count towards the address's limit
    for (let i = 0; i < 3; i++) {
      assert.isNull(await formError(visit, {}))
      await visit('/logout', {})
    }

    for (let i = 0; i < 20; i++) {
      const [message] = await fail(visit, 1, { email: `guess-${i}@example.com` })
      assert.equal(message, INCORRECT)
    }

    assert.equal(await formError(visit, {}), LOCKED)
  })

  test('holds against parallel guesses', async ({ assert }) => {
    const visit = await openLogin('203.0.113.6')
    let checked = 0
    const { verifyCredentials } = User
    User.verifyCredentials = async function (...args: Parameters<typeof verifyCredentials>) {
      checked++
      return verifyCredentials.apply(User, args)
    } as typeof verifyCredentials

    try {
      await Promise.all(
        Array.from({ length: 12 }, () => signIn(visit, { password: 'wrong-password' }))
      )
    } finally {
      User.verifyCredentials = verifyCredentials
    }

    assert.equal(checked, 5)
  })
})
