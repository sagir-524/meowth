import User from '#models/user'
import logger from '@adonisjs/core/services/logger'
import transmit from '@adonisjs/transmit/services/main'
import { ALERT_CHANNEL, type AlertMessage } from '#services/alert_text'
import type Notification from '#models/notification'

/** Each way out of the app. Web push is added here. */
const CHANNELS: ((alerts: AlertMessage[]) => void | Promise<void>)[] = [sendToOpenScreens]

/**
 * Where limit alerts leave the worker for people's devices.
 *
 * Called in the worker process, once per checked expense, right after its
 * alerts (one per limit reached) and their "notification_recipients" rows are
 * committed. It is not called again if it fails or the worker stops halfway:
 * the alerts are saved, and people still find them in the app. So one channel,
 * or one device, must not stop the others: catch errors where they happen.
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

async function alertMessages(alerts: Notification[]): Promise<AlertMessage[]> {
  const creators = await User.findMany(alerts.map((alert) => alert.createdBy))
  const names = new Map(creators.map((user) => [user.id, user.fullName || user.email]))

  return alerts.map((alert) => ({
    id: alert.id,
    categoryId: alert.categoryId,
    categoryName: alert.categoryName,
    expenseCategoryName: alert.expenseCategoryName,
    amount: alert.amount,
    total: alert.total,
    limitAmount: alert.limitAmount,
    month: alert.month,
    creatorName: names.get(alert.createdBy) ?? 'Someone',
  }))
}

/**
 * One message for all the alerts of an expense. The web server passes it on to
 * its open streams; this process has none. Publishing does not wait for Redis.
 */
function sendToOpenScreens(alerts: AlertMessage[]) {
  transmit.broadcast(ALERT_CHANNEL, { alerts })
}
