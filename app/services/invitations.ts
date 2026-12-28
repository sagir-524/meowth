import type User from '#models/user'
import Household from '#models/household'
import Invitation from '#models/invitation'
import InvitationMail from '#mails/invitation_mail'
import { createHash } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { afterAnswer, withoutWaiting } from '#services/after_answer'
import { deliverAlerts } from '#services/alert_delivery'
import { confirming } from '#services/confirmed_address'
import { endTokens, hashToken, lockPerson, makeToken } from '#services/email_tokens'
import { membersOf } from '#services/household_members'
import { joinHousehold, safeId, type HouseholdRef, type Member } from '#services/households'
import { notifyInvited, saveAnswerAlert } from '#services/invitation_alerts'
import { statusOf } from '#services/invitation_status'
import { sendMail } from '#services/mails'
import { clientNetwork, countTowards, isTooMany } from '#services/rate_limits'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Invitations to a household. Its owner invites an email address, and whoever
 * proves that the address is theirs can answer.
 *
 * Nothing here may tell the inviter whether an address has an account, or that
 * others have invited it. So it does the same for every address, and what
 * differs happens after the answer.
 *
 * Locking: everything here locks the household "for share" first, so that it is not
 * passed on meanwhile (see passing_on.ts). Whoever answers then locks their own row
 * in "users", then the invitation, then joins. So does telling them of it, without
 * the household (see invitation_alerts.ts). Inviting, sending again and cancelling
 * lock only the invitation after the household. So nobody waits for the invited
 * person while holding an invitation.
 */

/** How long an invitation can be answered, from its latest mail */
export const INVITATION_DAYS = 7

/** From one person to one address, over all their households */
export const INVITES_PER_INVITER_AND_EMAIL = 3
export const INVITES_PER_INVITER_HOUR = 10
export const INVITES_PER_INVITER_DAY = 30
export const INVITES_PER_HOUSEHOLD = 20
/** For everyone at one address together. Many people can share one. */
export const INVITES_PER_IP = 30

/** What one address gets from everyone together. The inviter is not told. */
export const INVITE_MAILS_PER_EMAIL_DAY = 5
export const INVITE_MAILS_PER_EMAIL_WEEK = 10

export { statusOf }
export type InvitationAnswer = 'accepted' | 'declined'

export type InvitationField = 'email' | 'invitation'

/** Thrown for input that breaks a business rule. The message can be shown to people. */
export class InvitationError extends Error {
  name = 'InvitationError'

  constructor(
    readonly field: InvitationField,
    message: string
  ) {
    super(message)
  }
}

const NOT_OWNER = 'Only the owner of this household can invite others'
const IS_MEMBER = 'This person is already in this household'
const IS_INVITED = 'This person is already invited. You can send the mail again'
const MISSING = 'This invitation does not exist'
const CLOSED = {
  accepted: 'This invitation was accepted already',
  declined: 'This invitation was declined already',
  cancelled: 'This invitation was cancelled',
  expired: 'This invitation is too old. Ask for a new one',
}

/**
 * Invites an address, which must be as the validator gives it. The mail and the
 * notification follow after "answered". Throws "E_TOO_MANY_REQUESTS" at a limit.
 */
export async function invite(
  email: string,
  member: Member,
  ip: string,
  answered: Promise<unknown>
): Promise<Invitation> {
  const token = makeToken()

  const invitation = await db
    .transaction(async (client) => {
      await requireOwner(member, client)
      // Before the look at the members, as this waits for an answer that is being
      // given: once that is done, either there is no open one or they are a member
      const waiting = await Invitation.query({ client })
        .where({ householdId: member.householdId, email })
        .whereNull('outcome')
        .forUpdate()
        .first()
      await refuseMembers(email, member, client)
      if (waiting && statusOf(waiting) === 'open') throw new InvitationError('email', IS_INVITED)
      await countInvite(email, member, ip)

      const fresh = waiting ?? new Invitation().useTransaction(client)
      return fresh
        .merge({ householdId: member.householdId, email, ...renewed(token, member) })
        .save()
    })
    .catch((error) => {
      // Another request has just invited them
      if (error.constraint !== 'invitations_open_unique') throw error
      throw new InvitationError('email', IS_INVITED)
    })

  tellAfter(answered, invitation, token)
  return invitation
}

/** Sends a new link, which ends the older one, and starts the days again */
export async function resendInvitation(
  id: number,
  member: Member,
  ip: string,
  answered: Promise<unknown>
): Promise<Invitation> {
  const token = makeToken()

  const invitation = await db.transaction(async (client) => {
    await requireOwner(member, client)
    const found = await lockOwn(id, member, client)
    const status = statusOf(found)
    if (status !== 'open' && status !== 'expired') {
      throw new InvitationError('invitation', CLOSED[status])
    }
    await refuseMembers(found.email, member, client)
    await countInvite(found.email, member, ip)

    return found.merge(renewed(token, member)).save()
  })

  tellAfter(answered, invitation, token)
  return invitation
}

/** Takes an invitation back. Doing so again changes nothing. */
export async function cancelInvitation(id: number, member: Member): Promise<Invitation> {
  return db.transaction(async (client) => {
    await requireOwner(member, client)
    const found = await lockOwn(id, member, client)
    const status = statusOf(found)
    if (status === 'cancelled') return found
    if (status === 'accepted' || status === 'declined') {
      throw new InvitationError('invitation', CLOSED[status])
    }

    return found.merge({ outcome: 'cancelled', closedAt: DateTime.now() }).save()
  })
}

export type Answered = {
  invitation: Invitation
  household: Household
  /** They had given the same answer before, so nothing changed */
  repeated: boolean
}

/**
 * Answers an invitation to this person's address. Someone who has not confirmed
 * that address needs the hash of the link in the mail, which proves that it is
 * theirs, and confirms it. To anyone else the invitation does not exist.
 */
export async function answerInvitation(
  id: number,
  answer: InvitationAnswer,
  { id: userId }: Pick<User, 'id'>,
  linkHash: string | null = null
): Promise<Answered> {
  const { alerts, ...answered } = await confirming(async (client, confirm) => {
    const named = await Invitation.find(safeId(id), { client })
    if (named) await keepOwner(named, client)
    // Saving the alert locks the inviter's row too. Two people who answer each
    // other at once must not wait for one another, so the lower id is always first.
    // Read again, as the household may have been passed on until now
    const found = await Invitation.find(safeId(id), { client })
    if (found && found.invitedBy < userId) {
      await client.rawQuery('select id from users where id = ? for key share', [found.invitedBy])
    }
    const person = await lockPerson(userId, client)
    const invitation = await Invitation.query({ client })
      .where({ id: safeId(id), email: person.email })
      .forUpdate()
      .first()
    if (!invitation || !(person.emailVerifiedAt || invitation.hash === linkHash)) {
      throw new InvitationError('invitation', MISSING)
    }
    const household = await Household.findOrFail(invitation.householdId, { client })

    const status = statusOf(invitation)
    if (status === answer) return { invitation, household, repeated: true, alerts: [] }
    if (status !== 'open') throw new InvitationError('invitation', CLOSED[status])

    if (!person.emailVerifiedAt) {
      await confirm(person)
      await endTokens(person, client, 'verify_email')
    }
    await invitation.merge({ outcome: answer, closedAt: DateTime.now() }).save()
    if (answer === 'accepted') await joinHousehold(household.id, person, { client })

    const alert = await saveAnswerAlert(invitation, answer, person, household, client)
    return { invitation, household, repeated: false, alerts: [alert] }
  })

  withoutWaiting(() => deliverAlerts(alerts), 'Could not send an answer')
  return answered
}

/** Whether someone can invite to this household, and see who is invited */
export async function canInvite(
  { id, householdId }: Member,
  client?: TransactionClientContract
): Promise<boolean> {
  const own = await Household.query({ client }).where({ id: householdId, ownerId: id }).first()
  return own !== null
}

/** What stands for somebody who has deleted their login. No address looks like this. */
export const DELETED_NAME = 'Deleted person'

/**
 * The invitations of a household, for its owner: the latest of each address, those
 * that can still be sent again first. Null for other members.
 */
export async function invitationsOf(member: Member): Promise<Invitation[] | null> {
  if (!(await canInvite(member))) return null

  const latest = db
    .from('invitations')
    .where('household_id', member.householdId)
    .groupBy('email')
    .max('id')
  return (
    Invitation.query()
      .where({ householdId: member.householdId })
      // "forgetAnswered" leaves one of each person who is gone
      .where((shown) => shown.whereIn('id', latest).orWhere('email', DELETED_NAME))
      .orderByRaw('outcome is not null, id desc')
      .limit(100)
  )
}

/**
 * For someone who deletes their login. An invitation that has no answer stays as it is,
 * open, too old or cancelled: if it changed, whoever sent it would see that the address
 * had an account. One that they answered said so already. It loses the address, or goes
 * if the list of the household shows a newer one instead of it. If that newer one is
 * theirs, those before it go, or they would appear in the list now.
 */
export async function forgetAnswered(email: string, client: TransactionClientContract) {
  const all = await Invitation.query({ client }).where({ email }).orderBy('id').forUpdate()
  const isAnswered = ({ outcome }: Invitation) => outcome === 'accepted' || outcome === 'declined'

  for (const ofHousehold of Map.groupBy(all, (one) => one.householdId).values()) {
    const latest = ofHousehold.at(-1)!
    const goes = ofHousehold.filter(
      (one) => one !== latest && (isAnswered(one) || isAnswered(latest))
    )
    const ids = goes.map((one) => one.id)
    // What the notifications say of these stays true
    await client
      .from('notifications')
      .whereIn('kind', ['invite_accepted', 'invite_declined'])
      .whereIn('invitation_id', ids)
      .update({ invitation_id: null })
    await client.from('invitations').whereIn('id', ids).delete()
    if (isAnswered(latest)) await latest.merge({ email: DELETED_NAME }).save()
  }
}

/** What this person can answer. Nothing until their address is confirmed. */
export async function invitationsFor({
  email,
  emailVerifiedAt,
}: Pick<User, 'email' | 'emailVerifiedAt'>): Promise<Invitation[]> {
  if (!emailVerifiedAt) return []

  return Invitation.query()
    .where({ email })
    .whereNull('outcome')
    .where('expiresAt', '>', DateTime.now().toSQL())
    .preload('household')
    .preload('inviter')
    .orderBy('id')
}

/** The invitation that a link is for, in any state. Null if the link was replaced. */
export async function invitationOfLink(hash: string | null): Promise<Invitation | null> {
  if (!hash) return null

  return Invitation.query().where({ hash }).preload('household').preload('inviter').first()
}

/** Whether a link proves that this address belongs to whoever opened it */
export async function provesAddress(hash: string | null, email: string): Promise<boolean> {
  const invitation = await invitationOfLink(hash)

  return invitation?.email === email && statusOf(invitation) === 'open'
}

const renewed = (token: string, { id }: Member) => ({
  hash: hashToken(token),
  invitedBy: id,
  expiresAt: DateTime.now().plus({ days: INVITATION_DAYS }),
})

/** Waits until the household has been passed on, and then keeps that from happening */
function keepOwner({ householdId }: HouseholdRef, client: TransactionClientContract) {
  return client.rawQuery('select id from households where id = ? for share', [householdId])
}

async function requireOwner(member: Member, client: TransactionClientContract) {
  await keepOwner(member, client)
  if (!(await canInvite(member, client))) throw new InvitationError('invitation', NOT_OWNER)
}

/** Reads all members, so that it takes the same time whoever has an account */
async function refuseMembers(email: string, member: Member, client: TransactionClientContract) {
  const members = await membersOf(member, client)
  if (members.some((one) => one.email === email)) throw new InvitationError('email', IS_MEMBER)
}

/** Locks an invitation of this household. One of another does not exist. */
async function lockOwn(id: number, { householdId }: Member, client: TransactionClientContract) {
  const found = await Invitation.query({ client })
    .where({ id: safeId(id), householdId })
    .forUpdate()
    .first()
  if (!found) throw new InvitationError('invitation', MISSING)

  return found
}

/** Redis needs no list of who was invited */
const addressKey = (email: string) => createHash('sha256').update(email).digest('hex')

/** The limits that the inviter is told about: all are about what they did themselves */
function countInvite(email: string, { id, householdId }: Member, ip: string) {
  return countTowards([
    {
      key: `invite_pair:${id}:${addressKey(email)}`,
      requests: INVITES_PER_INVITER_AND_EMAIL,
      duration: '1 day',
    },
    { key: `invite_hour:${id}`, requests: INVITES_PER_INVITER_HOUR, duration: '1 hour' },
    { key: `invite_day:${id}`, requests: INVITES_PER_INVITER_DAY, duration: '1 day' },
    { key: `invite_household:${householdId}`, requests: INVITES_PER_HOUSEHOLD, duration: '1 day' },
    { key: `invite_ip:${clientNetwork(ip)}`, requests: INVITES_PER_IP, duration: '1 hour' },
  ])
}

/**
 * Tells the invited person. Both parts start at a moment of their own, and one
 * that fails does not stop the other.
 */
function tellAfter(answered: Promise<unknown>, invitation: Invitation, token: string) {
  mailAfter(answered, invitation, token)
  afterAnswer(
    answered,
    () => notifyInvited(invitation.id),
    'Could not tell of an invitation. The next sweep of the worker does'
  )
}

/**
 * Sends the mail, unless the address got too many from everyone together. That
 * is only logged: telling the inviter would tell that others invited it too.
 */
function mailAfter(answered: Promise<unknown>, { id, hash }: Invitation, token: string) {
  afterAnswer(
    answered,
    async () => {
      // Not if it was cancelled or sent again since
      const invitation = await Invitation.query()
        .where({ id, hash })
        .whereNull('outcome')
        .preload('inviter')
        .first()
      if (!invitation) return

      const { email, inviter } = invitation
      const address = addressKey(email)
      try {
        await countTowards([
          {
            key: `invite_mail_day:${address}`,
            requests: INVITE_MAILS_PER_EMAIL_DAY,
            duration: '1 day',
          },
          {
            key: `invite_mail_week:${address}`,
            requests: INVITE_MAILS_PER_EMAIL_WEEK,
            duration: '7 days',
          },
        ])
      } catch (error) {
        if (!isTooMany(error)) throw error
        logger.info({ invitationId: id }, 'Sent no mail, as the address had too many')
        return
      }

      sendMail(new InvitationMail({ email, token, inviter: inviter.email, days: INVITATION_DAYS }))
    },
    'Could not send an invitation'
  )
}
