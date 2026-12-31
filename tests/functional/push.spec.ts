import type User from '#models/user'
import env from '#start/env'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import PushSubscription from '#models/push_subscription'
import { isPushService } from '#services/alerts/push_subscription_service'
import { baseUrl, browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createPerson } from '#tests/helpers/ledger'
import { fakePushService, type FakeDevice } from '#tests/helpers/push'

const SUBSCRIPTION = '/push/subscription'

async function signIn(visit: Browser, user: User, extra: Record<string, string> = {}) {
  await visit('/login')
  await visit('/login', { email: user.email, password: 'password', ...extra })
}

async function signedIn(user: User, extra?: Record<string, string>) {
  const visit = browser()
  await signIn(visit, user, extra)

  return visit
}

async function subscribe(visit: Browser, device: FakeDevice) {
  const response = await visit(SUBSCRIPTION, device.subscription as any)
  return response.status
}

/** What the page tells the browser about itself */
async function deviceOf(visit: Browser) {
  const { props } = await inertiaPage(visit, '/notifications')
  return (props.push as { key: string; device: string }).device
}

/** Who each subscription belongs to */
async function owners() {
  const rows = await PushSubscription.query().orderBy('id')
  return rows.map(({ endpoint, userId }) => [endpoint, userId])
}

test.group('Web push subscriptions', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('need sign-in', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const visit = browser()
    await visit('/login')

    for (const response of [
      await visit('/push/key'),
      await visit(SUBSCRIPTION, service.device().subscription as any),
      await visit(SUBSCRIPTION, {}, 'DELETE'),
      await visit('/push/test', {}),
    ]) {
      assert.equal(response.status, 302)
      assert.equal(response.headers.get('location'), '/login')
    }
    assert.lengthOf(await PushSubscription.all(), 0)
  })

  test('need the CSRF token', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const visit = await signedIn(await createPerson())
    await subscribe(visit, service.device())
    const token = visit.cookies.get('XSRF-TOKEN')!
    const answer = await visit('/push/key')
    const { key, csrfToken } = (await answer.json()) as { key: string; csrfToken: string }
    assert.equal(key, env.get('VAPID_PUBLIC_KEY'))

    visit.cookies.delete('XSRF-TOKEN')
    await visit(SUBSCRIPTION, service.device().subscription as any)
    visit.cookies.delete('XSRF-TOKEN')
    await visit(SUBSCRIPTION, {}, 'DELETE')
    assert.lengthOf(await PushSubscription.all(), 1)

    // The service worker's way, with the token from /push/key
    visit.cookies.set('XSRF-TOKEN', token)
    const cookie = [...visit.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    const response = await fetch(`${baseUrl()}${SUBSCRIPTION}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(service.device().subscription),
    })
    assert.equal(response.status, 204)
  })

  test('accept only the addresses of known push services', ({ assert }) => {
    const accepted = [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://jmt17.google.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
      'http://localhost:1234/only-in-tests',
    ]
    const refused = [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://fcm.googleapis.com@127.0.0.1/abc',
      'https://someone@fcm.googleapis.com/abc',
      'https://fcm.googleapis.com.example.com/abc',
      'https://evilfcm.googleapis.com/abc',
      'https://evil-notify.windows.com/abc',
      'https://localhost/abc',
      'http://127.0.0.1:6380/',
      'http://169.254.169.254/latest/meta-data',
      'https://[::1]/abc',
      'file:///etc/passwd',
      'nonsense',
    ]

    assert.deepEqual(accepted.filter(isPushService), accepted)
    assert.deepEqual(refused.filter(isPushService), [])
  })

  test('refuse {problem}')
    .with([
      { problem: 'an unknown address', change: { endpoint: 'https://example.com/push' } },
      {
        problem: 'an address that is too long',
        change: { endpoint: `https://fcm.googleapis.com/${'a'.repeat(2000)}` },
      },
      { problem: 'no keys', change: { keys: undefined } },
      { problem: 'a short secret', change: { keys: { auth: 'abc' } } },
      { problem: 'a key off the curve', change: { keys: { p256dh: `BA${'A'.repeat(85)}` } } },
    ])
    .run(async ({ assert, cleanup }, { change }) => {
      const service = await fakePushService(cleanup)
      const visit = await signedIn(await createPerson())
      const { endpoint, keys } = service.device().subscription
      const body = {
        endpoint: change.endpoint ?? endpoint,
        keys: 'keys' in change ? change.keys && { ...keys, ...change.keys } : keys,
      }

      await visit(SUBSCRIPTION, body as any)

      assert.lengthOf(await PushSubscription.all(), 0)
      assert.equal(await deviceOf(visit), 'off')
    })

  test('a browser has one, and only its own person sees it as on', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const [person, other] = [await createPerson(), await createPerson()]
    const [phone, laptop] = [await signedIn(person), await signedIn(person)]
    const [first, renewed, second] = [service.device(), service.device(), service.device()]
    assert.equal(await deviceOf(phone), 'off')

    assert.equal(await subscribe(phone, first), 204)
    assert.equal(await subscribe(laptop, second), 204)
    assert.equal(await deviceOf(phone), 'on')
    assert.equal(await deviceOf(await signedIn(other)), 'off')

    // The browser renews its subscription
    await subscribe(phone, renewed)
    await subscribe(phone, renewed)
    assert.sameDeepMembers(await owners(), [
      [renewed.subscription.endpoint, person.id],
      [second.subscription.endpoint, person.id],
    ])
  })

  test('logging out stops this device only', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const person = await createPerson()
    const [phone, laptop] = [await signedIn(person), await signedIn(person)]
    const kept = service.device()
    await subscribe(phone, service.device())
    await subscribe(laptop, kept)

    await phone('/logout', {})

    assert.deepEqual(await owners(), [[kept.subscription.endpoint, person.id]])
    assert.isFalse(phone.cookies.has('push_device'))
    // Off again for the same person too, although the browser may still have its half
    await signIn(phone, person)
    assert.equal(await deviceOf(phone), 'off')
    assert.equal(await deviceOf(laptop), 'on')
    // Nor may the service worker turn it on by itself
    const answer = await phone('/push/key')
    assert.isNull(((await answer.json()) as { key: null }).key)
  })

  test('logging out works in a session that "Remember me" started', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const visit = await signedIn(await createPerson(), { remember: 'on' })
    await subscribe(visit, service.device())

    // The session has expired: push goes on
    visit.cookies.delete('adonis-session')
    assert.lengthOf(await PushSubscription.all(), 1)
    assert.equal(await deviceOf(visit), 'on')

    await visit('/logout', {})
    assert.lengthOf(await PushSubscription.all(), 0)
  })

  test('someone else on the same browser starts with it off', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const [person, other] = [await createPerson(), await createPerson()]
    const visit = await signedIn(person)
    const device = service.device()
    await subscribe(visit, device)

    // Without a logout, as after an expired session
    visit.cookies.delete('adonis-session')
    await signIn(visit, other)
    assert.equal(await deviceOf(visit), 'off')
    assert.lengthOf(await PushSubscription.all(), 0)

    await subscribe(visit, device)
    assert.deepEqual(await owners(), [[device.subscription.endpoint, other.id]])
  })

  test('an address moves to whoever subscribes with it last', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const [person, other] = [await createPerson(), await createPerson()]
    const device = service.device()
    await subscribe(await signedIn(person), device)

    await subscribe(await signedIn(other), device)

    assert.deepEqual(await owners(), [[device.subscription.endpoint, other.id]])
  })

  test('a lost one is told apart from one that was turned off', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const visit = await signedIn(await createPerson())
    await subscribe(visit, service.device())

    await PushSubscription.query().delete()
    assert.equal(await deviceOf(visit), 'lost')

    await subscribe(visit, service.device())
    const response = await visit(SUBSCRIPTION, {}, 'DELETE')
    assert.equal(response.status, 204)
    assert.lengthOf(await PushSubscription.all(), 0)
    assert.equal(await deviceOf(visit), 'off')
  })

  test('the test notification goes to this device only', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const person = await createPerson()
    const visit = await signedIn(person)
    const [device, other] = [service.device(), service.device()]
    await subscribe(visit, device)
    await other.saveFor(person)

    await visit('/push/test', {}, 'POST', '/notifications')
    const page = await inertiaPage(visit, '/notifications')

    assert.equal(page.flash?.success, 'Test sent. It should appear in a few seconds')
    assert.deepEqual(
      device.messages().map(({ title }) => title),
      ['Test notification']
    )
    assert.lengthOf(other.requests(), 0)

    device.answer(410)
    await PushSubscription.query().update({ createdAt: new Date('2026-01-01') })
    await visit('/push/test', {}, 'POST', '/notifications')
    assert.equal(await deviceOf(visit), 'lost')
  })

  test('pages work without keys, and say so', async ({ assert, cleanup }) => {
    const key = env.get('VAPID_PUBLIC_KEY')
    cleanup(() => env.set('VAPID_PUBLIC_KEY', key))
    const visit = await signedIn(await createPerson())

    const { props } = await inertiaPage(visit, '/notifications')
    assert.deepEqual(props.push, { key, device: 'off' })

    env.set('VAPID_PUBLIC_KEY', '')
    const without = await inertiaPage(visit, '/notifications')
    assert.deepEqual(without.props.push, { key: null, device: 'off' })
  })

  test('the service worker and the manifest are served from the root', async ({ assert }) => {
    const worker = await fetch(`${baseUrl()}/sw.js`)
    assert.equal(worker.status, 200)
    assert.match(worker.headers.get('content-type')!, /^text\/javascript/)
    assert.equal(worker.headers.get('cache-control'), 'no-cache')

    const manifest = await fetch(`${baseUrl()}/manifest.webmanifest`)
    assert.match(manifest.headers.get('content-type')!, /^application\/manifest\+json/)
    const { icons } = (await manifest.json()) as { icons: { src: string }[] }
    for (const { src } of [...icons, { src: '/icons/apple-touch-icon.png' }]) {
      const { status } = await fetch(`${baseUrl()}${src}`)
      assert.equal(status, 200, src)
    }
  })
})
