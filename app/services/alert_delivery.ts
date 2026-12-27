import Notification from '#models/notification'
import logger from '@adonisjs/core/services/logger'
import transmit from '@adonisjs/transmit/services/main'
import { ALERT_CHANNEL, type AlertMessage } from '#services/alert_text'
import { alertMessages } from '#services/notifications'
import { queuePushes, startPushes } from '#services/push_delivery'
import type { DateTime } from 'luxon'
import type { ModelAttributes } from '@adonisjs/lucid/types/model'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** Each way out of the app. Web push finds the alerts in "push_deliveries" by itself. */
const CHANNELS: ((alerts: AlertMessage[]) => void | Promise<void>)[] = [
  sendToOpenScreens,
  startPushes,
]

/**
 * Saves a limit alert or a reminder for everyone, with the web push that is to
 * be sent before "expiresAt". Hand it to "deliverAlerts" after the commit.
 */
export async function saveAlert(
  columns: Partial<ModelAttributes<Notification>>,
  expiresAt: DateTime,
  client: TransactionClientContract
): Promise<Notification> {
  const alert = await Notification.create(columns, { client })
  // Columns that were left out are undefined until it is read back
  await alert.refresh()
  await client.rawQuery(
    'insert into notification_recipients (notification_id, user_id) select ?, id from users',
    [alert.id]
  )
  await queuePushes(alert, expiresAt, client)

  return alert
}

/**
 * Where limit alerts and reminders leave the worker for people's devices.
 *
 * Called in the worker process, once per checked expense or day of reminders,
 * right after "saveAlert" is committed. It never throws, and is not called again
 * if it fails or the worker stops halfway: trying again would not help, as the
 * alerts are saved. People still find them in the app, and the worker's sweep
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

  try {
    const messages = await alertMessages(alerts)

    const results = await Promise.allSettled(CHANNELS.map(async (send) => send(messages)))
    for (const result of results) {
      if (result.status === 'rejected') failed(result.reason)
    }
  } catch (error) {
    failed(error)
  }
}

/**
 * One message for all the alerts of an expense or a day. The web server passes
 * it on to its open streams; this process has none. Publishing does not wait
 * for Redis.
 */
function sendToOpenScreens(alerts: AlertMessage[]) {
  transmit.broadcast(ALERT_CHANNEL, { alerts })
}
