import type User from '#models/user'
import PushSubscription from '#models/push_subscription'
import { DateTime } from 'luxon'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Which browsers get web push, and which of them a request comes from.
 *
 * A browser that turned push on keeps a signed cookie with its row and person,
 * and outlives the session. So push goes on when a session merely ends, and the
 * server can stop it on logout without help from the browser. The cookie goes
 * when the person logs out or turns push off. A cookie without its row then
 * means that the server lost the subscription, and the browser may renew it.
 */

const COOKIE = 'push_device'
/** The longest that browsers allow. Each sign-in starts it afresh. */
const COOKIE_AGE = '400 days'

const LOCK = 'push_subscriptions'

/**
 * The push services of Chrome (and most others), Firefox, Safari and Edge. The
 * server sends requests to these addresses, which come from the browser, so no
 * other host is accepted.
 */
const PUSH_SERVICES = [
  /^fcm\.googleapis\.com$/,
  // Google's too, given out by Chromium builds other than Chrome's stable one
  /^jmt17\.google\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/,
]

export function isPushService(endpoint: string): boolean {
  const url = URL.parse(endpoint)
  if (!url || url.username || url.password) return false
  // The fake push service of the tests
  if (app.inTest && url.protocol === 'http:' && url.hostname === 'localhost') return true

  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    PUSH_SERVICES.some((host) => host.test(url.hostname))
  )
}

/** "lost": this browser had push on, but its subscription is gone */
export type DeviceState = 'on' | 'off' | 'lost'

type Device = { id: number; userId: number }
type Cookies = Pick<HttpContext, 'request' | 'response'>

export async function deviceState(
  request: HttpContext['request'],
  user: User
): Promise<DeviceState> {
  const device = readDevice(request)
  if (device?.userId !== user.id) return 'off'

  return (await PushSubscription.findBy(device)) ? 'on' : 'lost'
}

/** The subscription of the browser that sent the request */
export async function currentSubscription(request: HttpContext['request'], user: User) {
  const device = readDevice(request)
  return device?.userId === user.id ? PushSubscription.findBy(device) : null
}

/**
 * Turns push on for the browser that sent the request. A browser has one
 * subscription, so this replaces its older one, and takes it over from anyone
 * who used the same browser before.
 */
export async function subscribeDevice(
  { request, response }: Cookies,
  user: User,
  { endpoint, keys }: { endpoint: string; keys: { p256dh: string; auth: string } }
): Promise<void> {
  const device = readDevice(request)

  const { id } = await db.transaction(async (client) => {
    // Two tabs may do this at once
    await client.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [LOCK])

    const rows = await PushSubscription.query({ client })
      .where('endpoint', endpoint)
      .if(device, (query) => query.orWhere('id', device!.id))
    const row =
      rows.find((one) => one.endpoint === endpoint) ??
      rows[0] ??
      new PushSubscription().useTransaction(client)
    for (const other of rows) {
      if (other !== row) await other.delete()
    }

    if (row.endpoint !== endpoint) row.createdAt = DateTime.now()
    // An updated row keeps the alerts it has yet to get, but those of a previous
    // person are not sent (see "onlyToRecipients" in push_delivery_service.ts)
    return row.merge({ endpoint, p256Dh: keys.p256dh, auth: keys.auth, userId: user.id }).save()
  })

  writeDevice(response, { id, userId: user.id })
}

/** On logout, or when the person turns push off: stops it for this browser only */
export async function unsubscribeDevice({ request, response }: Cookies): Promise<void> {
  const device = readDevice(request)
  if (!device) return

  await PushSubscription.query().where('id', device.id).delete()
  response.clearCookie(COOKIE)
}

/**
 * Call it whenever a session starts. Keeps the cookie of the same person alive.
 * Anyone else starts with push off, and the previous person's stops here.
 */
export async function recogniseDevice(cookies: Cookies, user: User): Promise<void> {
  const device = readDevice(cookies.request)
  if (!device) return

  if (device.userId === user.id) writeDevice(cookies.response, device)
  else await unsubscribeDevice(cookies)
}

function readDevice(request: HttpContext['request']): Device | null {
  // Signed, so only this server can have written it
  const value: Partial<Device> | null = request.cookie(COOKIE)
  return value?.id && value.userId ? { id: value.id, userId: value.userId } : null
}

function writeDevice(response: HttpContext['response'], device: Device) {
  response.cookie(COOKIE, device, { maxAge: COOKIE_AGE })
}
