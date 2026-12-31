import User from '#models/user'
import Household from '#models/household'
import Invitation from '#models/invitation'
import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { deliverAlerts, saveAlert } from '#services/alerts/alert_delivery_service'
import { statusOf } from '#services/households/invitation_status'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Notifications about invitations: one for the invited person, if a confirmed
 * account uses the address, and one for whoever invited them, once they answer.
 *
 * Whether there is such an account must not show to the inviter. So the first is
 * never made while they wait, only after the answer. The invitation itself says
 * that it is still to be made, so the worker's sweep finds what was missed.
 */

/** What one person gets from everyone together, like the mails to one address */
export const INVITED_PER_DAY = 5
export const INVITED_PER_WEEK = 10

/** Later, a web push would look like news */
const SEND_WITHIN_HOURS = 24

/** A failed query has its values in its message, such as an address */
const brief = (error: unknown) => {
  const { name, code } = error as Error & { code?: string }
  return { name, code }
}

/**
 * Tells the invited person, if a confirmed account uses the address, they were not
 * told of this invitation before, and it can still be answered. Safe to call at any
 * time, also twice at once: only one call finds it untold, and only that delivers.
 */
export async function notifyInvited(id: number): Promise<void> {
  const alert = await db.transaction(async (client) => {
    const found = await Invitation.find(id, { client })
    const account =
      found &&
      (await User.query({ client })
        .where('email', found.email)
        .whereNotNull('emailVerifiedAt')
        .first())
    if (!account) return null

    // The person before the invitation, as answering locks them. They may have deleted
    // their login while this waited
    const person = await User.query({ client })
      .where({ id: account.id, email: found.email })
      .forUpdate()
      .first()
    if (!person) return null
    const invitation = await Invitation.query({ client }).where('id', id).forUpdate().firstOrFail()
    if (statusOf(invitation) !== 'open') return null
    const told = await Notification.query({ client })
      .where({ invitationId: id, kind: 'invited' })
      .first()
    if (told) return null
    if (!(await canBeTold(account, client))) {
      logger.info({ invitationId: id }, 'Told nobody of an invitation, as they had too many')
      return null
    }

    const household = await Household.findOrFail(invitation.householdId, { client })
    const inviter = await User.findOrFail(invitation.invitedBy, { client })
    return saveAlert(
      {
        kind: 'invited',
        invitationId: id,
        householdName: household.name,
        personName: inviter.displayName,
        personEmail: inviter.email,
      },
      { recipients: [account.id], expiresAt: DateTime.min(sendUntil(), invitation.expiresAt) },
      client
    )
  })

  if (alert) await deliverAlerts([alert])
}

/**
 * Tells someone whose address was just confirmed of what they were invited to
 * before. It never throws, as the address is confirmed by now, and the sweep makes
 * up for a failure.
 */
export async function notifyConfirmed({ id }: Pick<User, 'id'>): Promise<void> {
  try {
    await notifyEach(await untold(id))
  } catch (error) {
    logger.error({ userId: id, error: brief(error) }, 'Could not look for invitations')
  }
}

/**
 * The worker's part: open invitations whose person was not told, because the web
 * server stopped, something failed, or they had too many that day. Stops early once
 * the signal is aborted.
 */
export async function sweepInvitations(signal?: AbortSignal): Promise<void> {
  await notifyEach(await untold(), signal)
}

async function notifyEach(ids: number[], signal?: AbortSignal) {
  for (const id of ids) {
    if (signal?.aborted) return
    try {
      await notifyInvited(id)
    } catch (error) {
      logger.error({ invitationId: id, error: brief(error) }, 'Could not tell of an invitation')
    }
  }
}

/**
 * Tells whoever sent this invitation how it was answered. Call it in the transaction
 * of the answer, and hand the alert to "deliverAlerts" after the commit.
 */
export async function saveAnswerAlert(
  invitation: Invitation,
  answer: 'accepted' | 'declined',
  person: User,
  household: Household,
  client: TransactionClientContract
): Promise<Notification> {
  // It is answered, wherever they did that
  await NotificationRecipient.query({ client })
    .where('userId', person.id)
    .whereNull('readAt')
    .whereIn(
      'notificationId',
      client.from('notifications').select('id').where({ invitation_id: invitation.id })
    )
    .update({ readAt: DateTime.now().toJSDate() })

  return saveAlert(
    {
      kind: answer === 'accepted' ? 'invite_accepted' : 'invite_declined',
      householdId: household.id,
      invitationId: invitation.id,
      householdName: household.name,
      // Whoever declines gives no more away than the address that was invited
      personName: answer === 'accepted' ? person.displayName : person.email,
      personEmail: person.email,
    },
    { recipients: [invitation.invitedBy], expiresAt: sendUntil() },
    client
  )
}

const sendUntil = () => DateTime.now().plus({ hours: SEND_WITHIN_HOURS })

/**
 * Open invitations that a confirmed account is to be told of, for one person or for
 * all. One query, since the worker asks every minute and mostly finds nothing.
 */
async function untold(userId?: number): Promise<number[]> {
  const rows: { id: number }[] = await db
    .from('invitations')
    .join('users', 'users.email', 'invitations.email')
    .whereNotNull('users.email_verified_at')
    .if(userId, (query) => query.where('users.id', userId!))
    .whereNull('invitations.outcome')
    .where('invitations.expires_at', '>', new Date())
    .whereNotExists((told) =>
      told
        .from('notifications')
        .whereColumn('notifications.invitation_id', 'invitations.id')
        .where('notifications.kind', 'invited')
    )
    .whereRaw(HAS_ROOM, roomSince())
    .orderBy('invitations.id')
    .select('invitations.id')

  return rows.map(({ id }) => id)
}

/** Whether a person in "users" was told of fewer than the limits. Takes "roomSince()". */
const HAS_ROOM = `(
  select count(*) filter (where told.created_at > ?) < ${INVITED_PER_DAY}
    and count(*) < ${INVITED_PER_WEEK}
  from notification_recipients as recipients
  join notifications as told on told.id = recipients.notification_id
  where recipients.user_id = users.id and told.kind = 'invited' and told.created_at > ?
)`

const roomSince = () => {
  const now = DateTime.now()
  return [now.minus({ days: 1 }).toJSDate(), now.minus({ days: 7 }).toJSDate()]
}

/** Asked while the person is locked, so that two at once cannot both be the last */
async function canBeTold({ id }: User, client: TransactionClientContract): Promise<boolean> {
  const found = await User.query({ client }).where('id', id).whereRaw(HAS_ROOM, roomSince()).first()
  return found !== null
}
