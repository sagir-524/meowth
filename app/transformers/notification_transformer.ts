import { alertMessage, type NotificationList } from '#services/notifications'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** Needs the notification's creator loaded */
export default class NotificationTransformer extends BaseTransformer<
  NotificationList['items'][number]
> {
  toObject() {
    const { notification, readAt } = this.resource

    return {
      // Not spread, or its type would only keep what every kind has
      alert: alertMessage(notification, notification.creator),
      createdAt: notification.createdAt.toISO()!,
      read: readAt !== null,
    }
  }
}
