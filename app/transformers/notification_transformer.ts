import { statusOf } from '#services/households/invitation_status'
import { alertMessage, type ListedNotification } from '#services/alerts/notification_service'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** Needs the notification's creator and invitation loaded */
export default class NotificationTransformer extends BaseTransformer<ListedNotification> {
  toObject() {
    const { notification, readAt, householdName } = this.resource

    return {
      // Not spread, or its type would only keep what every kind has
      alert: alertMessage(notification, { creator: notification.creator, householdName }),
      createdAt: notification.createdAt.toISO()!,
      read: readAt !== null,
      // As it is now, unlike the alert, which only has what was true when it was made
      invitation:
        notification.kind === 'invited'
          ? {
              status: statusOf(notification.invitation),
              expiresAt: notification.invitation.expiresAt.toISO()!,
            }
          : null,
    }
  }
}
