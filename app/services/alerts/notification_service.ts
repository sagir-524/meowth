import User from '#models/user'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import type Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { viewableAnywhere } from '#services/access/account_access_service'
import { loansVisibleTo } from '#services/access/visibility_service'
import { isId } from '#utils/ids'
import type { AlertMessage } from '#services/alerts/alert_text'

/**
 * Saved limit alerts, reminders and news of invitations and loans, as one person sees them,
 * whichever household they have open. Whoever got one when it was saved has their own "read" state
 * for it (see "saveAlert" in app/services/alerts/alert_delivery_service.ts).
 *
 * The reminder of a card says what is owed on it. So whoever may no longer see that
 * in any household has lost it, until they may again ("currentCopies"). So has whoever
 * is not a member of the household that a notification is of, as someone who left. And
 * news of a loan says its amounts, so it is lost with sight of the loan.
 */

export const PER_PAGE = 20

type UserRef = { id: number }

/** A notification and one of the people who have it */
export type Copy = { notification: Notification; userId: number }

export type ListedNotification = {
  notification: Notification
  readAt: DateTime | null
  /** For "alertMessage" */
  householdName: string | null
}

export type NotificationList = {
  /** Newest first, with "creator" (who entered the expense, or null) and "invitation" loaded */
  items: ListedNotification[]
  /** "page" is never past "lastPage" */
  pagination: { page: number; lastPage: number; total: number }
}

export async function listNotifications(user: UserRef, page = 1): Promise<NotificationList> {
  const total = await count(user)
  const lastPage = Math.max(1, Math.ceil(total / PER_PAGE))
  const current = Math.min(Math.max(1, page), lastPage)

  const rows = await currentCopies()
    .where('userId', user.id)
    .preload('notification', (notification) =>
      notification.preload('creator').preload('invitation')
    )
    .orderBy('notificationId', 'desc')
    .offset((current - 1) * PER_PAGE)
    .limit(PER_PAGE)
  const householdName = await householdNames(rows)

  return {
    items: rows.map((row) => ({
      notification: row.notification,
      readAt: row.readAt,
      householdName: householdName(row),
    })),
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

/** A notification this person has. Null for any other, whether or not it exists. */
export async function findNotification(user: UserRef, id: number): Promise<Notification | null> {
  if (!isId(id)) return null

  const row = await currentCopies()
    .where('userId', user.id)
    .where('notificationId', id)
    .preload('notification')
    .first()
  return row && row.notification
}

/** Each notification as that person gets it, in the same order */
export async function alertMessages(copies: Copy[]): Promise<AlertMessage[]> {
  const ids = copies.flatMap(({ notification: { createdBy } }) => createdBy ?? [])
  const users = await User.findMany([...new Set(ids)])
  const creators = new Map(users.map((user) => [user.id, user]))
  const householdName = await householdNames(copies)

  return copies.map((copy) =>
    alertMessage(copy.notification, {
      creator: creators.get(copy.notification.createdBy ?? 0) ?? null,
      householdName: householdName(copy),
    })
  )
}

/**
 * Finds the household to name in a copy: only for a person who belongs to
 * several now, as anyone else knows which one it is.
 */
async function householdNames(copies: Copy[]): Promise<(copy: Copy) => string | null> {
  const ids = copies.flatMap(({ notification: { householdId } }) => householdId ?? [])
  if (ids.length === 0) return () => null

  const several = await HouseholdMember.query()
    .whereIn('userId', [...new Set(copies.map(({ userId }) => userId))])
    .whereNull('leftAt')
    .select('userId')
    .groupBy('userId')
    .havingRaw('count(*) > 1')
  if (several.length === 0) return () => null

  const people = new Set(several.map(({ userId }) => userId))
  const households = await Household.findMany([...new Set(ids)])
  const names = new Map(households.map(({ id, name }) => [id, name]))

  return ({ notification, userId }) =>
    people.has(userId) ? (names.get(notification.householdId ?? 0) ?? null) : null
}

/** "creator" is who entered the expense, or did what a loan alert tells. Reminders have none. */
export function alertMessage(
  alert: Notification,
  { creator, householdName }: { creator: User | null; householdName: string | null }
): AlertMessage {
  const { id, kind } = alert

  // The database makes sure that each kind has its own columns
  if (kind === 'invited' || kind === 'invite_accepted' || kind === 'invite_declined') {
    return {
      kind,
      id,
      // Named for everyone, from the copy
      householdName: null,
      invitationId: alert.invitationId,
      household: alert.householdName!,
      person: alert.personName!,
      personEmail: alert.personEmail,
    }
  }

  const amount = alert.amount!
  const creatorName = creator ? creator.displayName : 'Someone'
  if (kind === 'loan_shared' || kind === 'loan_repaid') {
    return {
      kind,
      id,
      householdName,
      loanId: alert.loanId!,
      person: alert.name!,
      amount,
      outstanding: alert.outstanding!,
      creatorName,
    }
  }
  if (kind !== 'limit') {
    return {
      kind,
      id,
      householdName,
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
    householdName,
    categoryId: alert.categoryId,
    categoryName: alert.categoryName!,
    expenseCategoryName: alert.expenseCategoryName!,
    amount,
    total: alert.total!,
    limitAmount: alert.limitAmount!,
    month: alert.month!,
    creatorName,
  }
}

/**
 * What people were sent, but for the reminders of cards whose balance they can no
 * longer see, for news of loans that they cannot see now, and for whatever is of a
 * household that they do not belong to now
 */
export function currentCopies() {
  return NotificationRecipient.query().whereDoesntHave('notification', (notification) =>
    notification
      .where((card) =>
        card
          .where('kind', 'card_due')
          .whereNotIn('accountId', viewableAnywhere('notification_recipients.user_id'))
      )
      .orWhere((loan) =>
        loan
          .whereNotNull('loanId')
          .whereNotExists(
            loansVisibleTo('notification_recipients.user_id').whereColumn(
              'loans.id',
              'notifications.loan_id'
            )
          )
      )
      // Also for loans: whoever added one sees it, but not from outside its household
      .orWhere((other) =>
        other
          .whereNotNull('householdId')
          .whereNotExists(
            db
              .from('household_members as membership')
              .whereColumn('membership.household_id', 'notifications.household_id')
              .whereColumn('membership.user_id', 'notification_recipients.user_id')
              .whereNull('membership.left_at')
          )
      )
  )
}

async function count(user: UserRef, { unread = false } = {}): Promise<number> {
  const [row] = await currentCopies()
    .where('userId', user.id)
    .if(unread, (query) => query.whereNull('readAt'))
    .count('* as total')

  return row.$extras.total
}
