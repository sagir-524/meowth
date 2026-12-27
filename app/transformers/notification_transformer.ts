import { alertMessage, type ListedNotification } from '#services/notifications'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** Needs the notification's creator loaded */
export default class NotificationTransformer extends BaseTransformer<ListedNotification> {
  toObject() {
    const { notification, readAt, householdName } = this.resource

    return {
      // Not spread, or its type would only keep what every kind has
      alert: alertMessage(notification, { creator: notification.creator, householdName }),
      createdAt: notification.createdAt.toISO()!,
      read: readAt !== null,
    }
  }
}
