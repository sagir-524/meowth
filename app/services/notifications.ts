import User from '#models/user'
import type Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import { DateTime } from 'luxon'
import { isId } from '#services/ledger'
import type { AlertMessage } from '#services/alert_text'

/**
 * Saved limit alerts and reminders, as one person sees them. Everyone who had an
 * account when one was saved has their own "read" state for it.
 */

export const PER_PAGE = 20

type UserRef = { id: number }

export type NotificationList = {
  /** Newest first, with "creator" (who entered the expense, or null) loaded */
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
  const ids = alerts.map(({ createdBy }) => createdBy).filter((id) => id !== null)
  const users = await User.findMany(ids)
  const creators = new Map(users.map((user) => [user.id, user]))

  return alerts.map((alert) => alertMessage(alert, creators.get(alert.createdBy ?? 0) ?? null))
}

/** "creator" is who entered the expense. Reminders have none. */
export function alertMessage(alert: Notification, creator: User | null): AlertMessage {
  const { id, kind, amount } = alert

  // The database makes sure that each kind has its own columns
  if (kind !== 'limit') {
    return {
      kind,
      id,
      scheduledItemId: alert.scheduledItemId,
      accountId: alert.accountId,
      name: alert.name!,
      amount,
      dueOn: alert.dueOn!,
      madeOn: alert.madeOn!,
    }
  }

  return {
    kind,
    id,
    categoryId: alert.categoryId,
    categoryName: alert.categoryName!,
    expenseCategoryName: alert.expenseCategoryName!,
    amount,
    total: alert.total!,
    limitAmount: alert.limitAmount!,
    month: alert.month!,
    creatorName: creator ? creator.fullName || creator.email : 'Someone',
  }
}

async function count(user: UserRef, { unread = false } = {}): Promise<number> {
  const [row] = await NotificationRecipient.query()
    .where('userId', user.id)
    .if(unread, (query) => query.whereNull('readAt'))
    .count('* as total')

  return row.$extras.total
}
