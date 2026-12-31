import PushDelivery from '#models/push_delivery'
import PushSubscription from '#models/push_subscription'
import { DateTime } from 'luxon'
import { generateRequestDetails } from 'web-push'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { alertBody, alertTitle } from '#services/alerts/alert_text'
import { alertMessages, currentCopies } from '#services/alerts/notification_service'
import { statusOf } from '#services/households/invitation_status'
import { pushKeys, type PushKeys } from '#services/alerts/push_keys'
import type Notification from '#models/notification'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Web push, sent by the worker, or by the web server for what happens there.
 *
 * A "push_deliveries" row says that a device has yet to get an alert. It is
 * saved with the alert and deleted once the push service has accepted it, so
 * whatever happens in between is made up for by a later sweep. If the worker
 * stops after the push service accepted an alert but before that is saved, it
 * is sent again; its tag then makes the device replace the first one. (Not the
 * push services' own "Topic" header: Google's keeps only four topics for a
 * device that is off, and would lose the other alerts.)
 */

/** Minutes to wait after each failed attempt. After one more, it is given up. */
const RETRY_AFTER = [1, 5, 15, 60]

/** For a push service to answer */
const TIMEOUT = 10_000

/** How long a delivery belongs to whoever sends it: longer than the timeout */
const CLAIM_SECONDS = 60

/**
 * Google may say that a subscription is gone when it is only seconds old, and
 * accept it a second later. So a new one is tried again before it is removed.
 */
const NEW_FOR_SECONDS = 60

/** What the service worker (public/sw.js) shows. The same tag replaces, not repeats. */
type Push = { title: string; body: string; tag: string }

const sending = new Set<Promise<void>>()

/**
 * For the devices of the alert's recipients. Call it in the transaction that
 * saves both. From "expiresAt" on it would look like news, so it is no longer
 * sent.
 */
export async function queuePushes(
  alert: Notification,
  expiresAt: DateTime,
  client: TransactionClientContract
): Promise<void> {
  const now = DateTime.now()
  if (!pushKeys() || expiresAt <= now) return

  // The lock skips a device that is being logged out, instead of failing on it
  await client.rawQuery(
    `insert into push_deliveries
       (notification_id, push_subscription_id, attempts, next_attempt_at, expires_at)
     select ?, id, 0, ?, ? from push_subscriptions
     where user_id in (select user_id from notification_recipients where notification_id = ?)
     order by id for key share`,
    [alert.id, now.toJSDate(), expiresAt.toJSDate(), alert.id]
  )
}

/**
 * Starts sending what is due, each delivery by itself, and does not wait for
 * the push services: a slow one must not hold up the next limit check.
 */
export async function startPushes(): Promise<void> {
  const keys = pushKeys()
  if (!keys) return

  const deliveries = await onlyWanted(await claimDue())
  if (deliveries.length === 0) return

  const messages = await alertMessages(
    deliveries.map(({ notification, pushSubscription }) => ({
      notification,
      userId: pushSubscription.userId,
    }))
  )
  deliveries.forEach((delivery, index) => {
    const alert = messages[index]
    const push = { title: alertTitle(alert), body: alertBody(alert), tag: `alert-${alert.id}` }
    const task = deliver(delivery, push, keys)
      .catch((error) => {
        logger.error({ err: error, pushDeliveryId: delivery.id }, 'Could not finish a push')
      })
      .finally(() => sending.delete(task))
    sending.add(task)
  })
}

/** Waits for everything "startPushes" started */
export async function pushesSettled(): Promise<void> {
  await Promise.all(sending)
}

/** Sends again what failed or was interrupted, and drops what is too old */
export async function sweepPushes(): Promise<void> {
  await PushDelivery.query().where('expiresAt', '<=', DateTime.now().toJSDate()).delete()
  await startPushes()
}

/** Straight from the web server, to tell the person at once whether it works */
export async function sendTestPush(
  subscription: PushSubscription
): Promise<'sent' | 'gone' | 'failed'> {
  const keys = pushKeys()
  if (!keys) return 'failed'

  const push = {
    title: 'Test notification',
    body: 'Limit alerts, reminders and loan news will look like this.',
    tag: `test-${Date.now()}`,
  }
  return send(subscription, push, 60, keys).then(({ outcome }) => outcome)
}

/**
 * Takes the deliveries that are due, so that no other run sends them too. If
 * this process dies, they are due again when the claim runs out.
 */
async function claimDue(): Promise<PushDelivery[]> {
  const now = DateTime.now()
  const claimed = await db.rawQuery<{ rows: { id: number }[] }>(
    `update push_deliveries set attempts = attempts + 1, next_attempt_at = ?
     where id in (
       select id from push_deliveries
       where next_attempt_at <= ? and expires_at > ?
       for update skip locked
     )
     returning id`,
    [now.plus({ seconds: CLAIM_SECONDS }).toJSDate(), now.toJSDate(), now.toJSDate()]
  )
  if (claimed.rows.length === 0) return []

  return PushDelivery.query()
    .whereIn(
      'id',
      claimed.rows.map(({ id }) => id)
    )
    .preload('notification', (notification) => notification.preload('invitation'))
    .preload('pushSubscription')
    .orderBy('id')
}

/**
 * Drops what was queued for a device before someone else took it over, as its
 * subscription is then theirs, an invitation that can no longer be answered, the bill
 * of a card whose balance they can no longer see, and what is of a household that they
 * have left.
 * Asks at the last moment, whatever happened since.
 */
async function onlyWanted(deliveries: PushDelivery[]): Promise<PushDelivery[]> {
  if (deliveries.length === 0) return []

  const recipients = await currentCopies().whereIn('notificationId', [
    ...new Set(deliveries.map(({ notificationId }) => notificationId)),
  ])
  const wanted = new Set(recipients.map((row) => `${row.notificationId} ${row.userId}`))
  const isTheirs = ({ notificationId, pushSubscription }: PushDelivery) =>
    wanted.has(`${notificationId} ${pushSubscription.userId}`)
  const isOver = ({ notification: { kind, invitation } }: PushDelivery) =>
    kind === 'invited' && statusOf(invitation) !== 'open'
  const isWanted = (delivery: PushDelivery) => isTheirs(delivery) && !isOver(delivery)

  const others = deliveries.filter((delivery) => !isWanted(delivery))
  if (others.length > 0) {
    await PushDelivery.query()
      .whereIn(
        'id',
        others.map(({ id }) => id)
      )
      .delete()
  }

  return deliveries.filter(isWanted)
}

async function deliver(delivery: PushDelivery, push: Push, keys: PushKeys): Promise<void> {
  const { pushSubscription: subscription, attempts, expiresAt } = delivery
  // The push service drops it when it is too old, if the device is off until then
  const ttl = Math.max(0, Math.floor(expiresAt.diffNow('seconds').seconds))

  const { outcome, retryAfter } = await send(subscription, push, ttl, keys)
  if (outcome === 'gone') return

  if (outcome === 'failed' && attempts <= RETRY_AFTER.length) {
    const seconds = Math.max(RETRY_AFTER[attempts - 1] * 60, retryAfter)
    await PushDelivery.query()
      .where('id', delivery.id)
      .update({ nextAttemptAt: DateTime.now().plus({ seconds }).toJSDate() })
    return
  }

  if (outcome === 'failed') {
    logger.warn({ pushSubscriptionId: subscription.id }, 'Gave up sending an alert to a device')
  }
  await PushDelivery.query().where('id', delivery.id).delete()
}

type Result = { outcome: 'sent' | 'gone' | 'failed'; retryAfter: number }

/** One request to the push service. Never throws for what the service does. */
async function send(
  subscription: PushSubscription,
  push: Push,
  ttl: number,
  keys: PushKeys
): Promise<Result> {
  const { id, endpoint, p256Dh: p256dh, auth } = subscription
  const failed = { outcome: 'failed', retryAfter: 0 } as const

  let response: Response
  let reason: string
  try {
    const { method, headers, body } = generateRequestDetails(
      { endpoint, keys: { p256dh, auth } },
      JSON.stringify(push),
      { vapidDetails: keys, TTL: ttl, urgency: 'high' }
    )
    response = await fetch(endpoint, {
      method,
      // "fetch" works out the length itself
      headers: Object.entries(headers)
        .filter(([name]) => name !== 'Content-Length')
        .map(([name, value]): [string, string] => [name, String(value)]),
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT),
    })
    const text = await response.text()
    reason = text.slice(0, 200)
  } catch (error) {
    // "fetch" keeps the reason in the cause
    const { cause, message } = error as Error & { cause?: Error }
    logger.warn(
      { reason: cause?.message ?? message, pushSubscriptionId: id },
      'Could not reach a push service'
    )
    return failed
  }

  const { status } = response
  if (response.ok) {
    await PushSubscription.query().where('id', id).update({ lastUsedAt: new Date() })
    return { outcome: 'sent', retryAfter: 0 }
  }

  // The endpoint is a secret, so logs only have the id
  const details = { status, reason, pushSubscriptionId: id }
  const isNew = subscription.createdAt.diffNow('seconds').seconds > -NEW_FOR_SECONDS
  if ((status === 404 || status === 410) && !isNew) {
    logger.info(details, 'A device no longer gets push, so its subscription is removed')
    // Not if the browser has renewed it in the meantime
    await PushSubscription.query().where({ id, endpoint }).delete()
    return { outcome: 'gone', retryAfter: 0 }
  }
  if (status === 401 || status === 403) {
    logger.error(
      details,
      'A push service refused the VAPID keys. Check that they have not changed and that the web server and the worker have the same ones'
    )
  } else {
    logger.warn(details, 'A push service did not accept an alert')
  }

  return { outcome: 'failed', retryAfter: Number(response.headers.get('Retry-After')) || 0 }
}
