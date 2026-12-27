import logger from '@adonisjs/core/services/logger'
import transmit from '@adonisjs/transmit/services/main'
import { ALERT_CHANNEL, type AlertMessage } from '#services/alert_text'
import { alertMessages } from '#services/notifications'
import { startPushes } from '#services/push_delivery'
import type Notification from '#models/notification'

/** Each way out of the app. Web push finds the alerts in "push_deliveries" by itself. */
const CHANNELS: ((alerts: AlertMessage[]) => void | Promise<void>)[] = [
  sendToOpenScreens,
  startPushes,
]

/**
 * Where limit alerts leave the worker for people's devices.
 *
 * Called in the worker process, once per checked expense, right after its
 * alerts (one per limit reached) and their "notification_recipients" rows are
 * committed. It is not called again if it fails or the worker stops halfway.
 * People still find the alerts in the app, and the worker's sweep sends the web
 * push that is left. One channel, or one device, must not stop the others.
 */
export async function deliverAlerts(alerts: Notification[]): Promise<void> {
  const messages = await alertMessages(alerts)

  const results = await Promise.allSettled(CHANNELS.map(async (send) => send(messages)))
  for (const result of results) {
    if (result.status === 'rejected') {
      logger.error({ err: result.reason }, 'Could not send limit alerts')
    }
  }
}

/**
 * One message for all the alerts of an expense. The web server passes it on to
 * its open streams; this process has none. Publishing does not wait for Redis.
 */
function sendToOpenScreens(alerts: AlertMessage[]) {
  transmit.broadcast(ALERT_CHANNEL, { alerts })
}
