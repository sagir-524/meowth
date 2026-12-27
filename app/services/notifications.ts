import User from '#models/user'
import type Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import { DateTime } from 'luxon'
import { isId } from '#services/ledger'
import type { AlertMessage } from '#services/alert_text'

/**
 * Saved alerts, as one person sees them. Everyone who had an account when an
 * alert was saved has their own "read" state for it.
 */

export const PER_PAGE = 20

type UserRef = { id: number }

export type NotificationList = {
  /** Newest first, with "creator" (who entered the expense) loaded */
  items: { notification: Notification; readAt: DateTime | null }[]
  /** "page" is never past "lastPage" */
  pagination: { page: number; lastPage: number; total: number }
}

export async function listNotifications(user: UserRef, page = 1): Promise<NotificationList> {
  const total = await count(user)
  const lastPage = Math.max(1, Math.ceil(total / PER_PAGE))
  const current = Math.min(Math.max(1, page), lastPage)

  const rows = await NotificationRecipient.query()
    .where('userId', user.id)
    .preload('notification', (notification) => notification.preload('creator'))
    .orderBy('notificationId', 'desc')
    .offset((current - 1) * PER_PAGE)
    .limit(PER_PAGE)

  return {
    items: rows.map(({ notification, readAt }) => ({ notification, readAt })),
    pagination: { page: current, lastPage, total },
  }
}

export function unreadCount(user: UserRef): Promise<number> {
  return count(user, { unread: true })
}

/**
 * Marks a notification as read for one person only. Does nothing if they have
 * read it already or never got it.
 */
export async function markRead(user: UserRef, notificationId: number): Promise<void> {
  if (!isId(notificationId)) return

  await NotificationRecipient.query()
    .where({ userId: user.id, notificationId })
    .whereNull('readAt')
    .update({ readAt: DateTime.now().toJSDate() })
}

export async function markAllRead(user: UserRef): Promise<void> {
  await NotificationRecipient.query()
    .where('userId', user.id)
    .whereNull('readAt')
    .update({ readAt: DateTime.now().toJSDate() })
}

/** Alerts as they are sent out, in the same order */
export async function alertMessages(alerts: Notification[]): Promise<AlertMessage[]> {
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

async function count(user: UserRef, { unread = false } = {}): Promise<number> {
  const [row] = await NotificationRecipient.query()
    .where('userId', user.id)
    .if(unread, (query) => query.whereNull('readAt'))
    .count('* as total')

  return row.$extras.total
}
