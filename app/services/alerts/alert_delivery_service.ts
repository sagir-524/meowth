import Notification from '#models/notification'
import logger from '@adonisjs/core/services/logger'
import transmit from '@adonisjs/transmit/services/main'
import { alertChannel, type AlertMessage } from '#services/alerts/alert_text'
import { alertMessages, currentCopies } from '#services/alerts/notification_service'
import { queuePushes, startPushes } from '#services/alerts/push_delivery_service'
import type { DateTime } from 'luxon'
import type { ModelAttributes } from '@adonisjs/lucid/types/model'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** Each way out of the app. Web push finds the alerts in "push_deliveries" by itself. */
const CHANNELS: ((alerts: Notification[]) => Promise<void>)[] = [sendToOpenScreens, startPushes]

/**
 * Saves an alert for exactly these people, with the web push to their devices
 * that is to be sent before "expiresAt". Hand it to "deliverAlerts" after the
 * commit.
 */
export async function saveAlert(
  columns: Partial<ModelAttributes<Notification>>,
  { recipients, expiresAt }: { recipients: number[]; expiresAt: DateTime },
  client: TransactionClientContract
): Promise<Notification> {
  const alert = await Notification.create(columns, { client })
  // Columns that were left out are undefined until it is read back
  await alert.refresh()
  // Locked, so that nobody who is deleting their login right now is among them
  await client.rawQuery(
    `insert into notification_recipients (notification_id, user_id)
     select ?, id from users where id = any(?) and deleted_at is null order by id for share`,
    [alert.id, recipients]
  )
  await queuePushes(alert, expiresAt, client)

  return alert
}

/**
 * Where alerts leave for the devices of the people they were saved for.
 *
 * Called once per checked expense, run of reminders, invitation or answer, right after "saveAlert"
 * is committed, in the worker or the web server. It never throws, and is not
 * called again if it fails or the process stops halfway: trying again would not
 * help, as the alerts are saved. People still find them in the app, and the worker's sweep
 * sends the web push that is left. One channel, or one device, must not stop
 * the others.
 */
export async function deliverAlerts(alerts: Notification[]): Promise<void> {
  if (alerts.length === 0) return
  const failed = (error: unknown) =>
    logger.error(
      { err: error, notificationIds: alerts.map(({ id }) => id) },
      'Could not send alerts'
    )

  const results = await Promise.allSettled(CHANNELS.map((send) => send(alerts)))
  for (const result of results) {
    if (result.status === 'rejected') failed(result.reason)
  }
}

/**
 * One message for each person, on their own channel, with all of these alerts
 * that are theirs. It reaches the streams of this process, and through Redis
 * those of the others, once each. Publishing does not wait for Redis.
 */
async function sendToOpenScreens(alerts: Notification[]) {
  const saved = new Map(alerts.map((alert) => [alert.id, alert]))
  // Without those who have left the household since it was saved
  const recipients = await currentCopies()
    .whereIn('notificationId', [...saved.keys()])
    .orderBy(['userId', 'notificationId'])
  const copies = recipients.map(({ notificationId, userId }) => ({
    notification: saved.get(notificationId)!,
    userId,
  }))
  const messages = await alertMessages(copies)

  const byPerson = new Map<number, AlertMessage[]>()
  copies.forEach(({ userId }, index) => {
    byPerson.set(userId, [...(byPerson.get(userId) ?? []), messages[index]])
  })
  for (const [userId, theirs] of byPerson) {
    transmit.broadcast(alertChannel(userId), { alerts: theirs })
  }
}
