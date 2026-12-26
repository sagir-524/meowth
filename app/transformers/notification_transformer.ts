import type { NotificationList } from '#services/notifications'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** Needs the alert's creator loaded */
export default class NotificationTransformer extends BaseTransformer<
  NotificationList['items'][number]
> {
  toObject() {
    const { notification, readAt } = this.resource
    const { creator } = notification

    return {
      id: notification.id,
      categoryId: notification.categoryId,
      categoryName: notification.categoryName,
      expenseCategoryName: notification.expenseCategoryName,
      amount: notification.amount,
      total: notification.total,
      limitAmount: notification.limitAmount,
      month: notification.month,
      creatorName: creator.fullName || creator.email,
      createdAt: notification.createdAt.toISO()!,
      read: readAt !== null,
    }
  }
}
