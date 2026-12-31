import type User from '#models/user'
import Account from '#models/account'
import type Household from '#models/household'
import HouseholdMember from '#models/household_member'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { retryDeadlocks } from '#utils/deadlocks'
import { findMemberById, findMemberIds } from '#services/households/household_member_service'
import { lockHousehold } from '#services/households/household_service'
import { safeId } from '#utils/ids'
import type { Member } from '#services/households/member'
import { countLoansLostWith } from '#services/loans/loan_query_service'
import {
  hasScheduledItems,
  isAccountPlanned,
  releaseScheduledItems,
} from '#services/planning/scheduled_item_service'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import HouseholdException from '#exceptions/household_exception'

/**
 * The end of a membership, however it comes about: "leaveHousehold" and "removeMember"
 * decide who may, and "endMembership" does what the database needs, for them and for
 * whatever else ends one.
 *
 * Their row stays, with "left_at" (see "household_member_service.ts"). PostgreSQL then removes
 * the rights on accounts that they had or gave in the household, closes it if it was
 * their open one, and refuses every new row that names them there. It also refuses to
 * let the owner go ("household_members_owner_stays").
 *
 * Locking: a write that is being saved holds its accounts, and then locks the members
 * that its rows name "for share". So this takes everything in the order of a write:
 * their scheduled costs, the accounts that they or others lose the use of, the person,
 * and the membership last. Whatever was before it is saved, and whatever comes after
 * finds them gone. The person is locked "for no key update" only: a write that has
 * locked the membership also refers to them, and "for update" would block the two.
 *
 * Those who decide lock the household before all that ("lockHousehold"). So its owner
 * stays the same meanwhile, and of two who end the same membership one comes after.
 */

const OWNER_STAYS =
  'You own this household, so you cannot leave it. Pass it on to another member first'
const ONLY_MEMBER =
  'You are the only member of this household, so you cannot leave it. You can delete it instead'
const NOT_OWNER = 'Only the owner of this household can remove others'
const NOT_ONESELF = 'You cannot remove yourself. Pass the household on first, and then leave it'
const NOT_ONESELF_ALONE =
  'You cannot remove yourself. You are the only member of this household, so you can delete it instead'
const NO_MEMBER = 'This person is not in this household'

/**
 * Ends one's own membership, which the owner cannot. "repeated" says that it had ended
 * just before, as with a second press or when the owner removed them.
 */
export async function leaveHousehold(
  member: Member
): Promise<{ household: Household; repeated: boolean }> {
  const attempt = () =>
    db.transaction(async (client) => {
      const household = await lockHousehold(member, client)
      if (household.ownerId === member.id) {
        const members = await findMemberIds(member, client)
        throw new HouseholdException('household', members.length > 1 ? OWNER_STAYS : ONLY_MEMBER)
      }

      return { household, repeated: !(await endMembership(member, client)) }
    })

  try {
    return await retryDeadlocks(attempt)
  } catch (error) {
    throw asOwnerStays(error)
  }
}

/**
 * Ends the membership of someone else, for the owner. Nothing here may tell the owner
 * what else that person has there, such as loans that nobody can see any more.
 */
export async function removeMember(
  userId: number,
  member: Member
): Promise<{ household: Household; person: User }> {
  const attempt = async (client: TransactionClientContract) => {
    const household = await lockHousehold(member, client)
    if (household.ownerId !== member.id) throw new HouseholdException('household', NOT_OWNER)
    if (userId === member.id) {
      const members = await findMemberIds(member, client)
      throw new HouseholdException(
        'household',
        members.length > 1 ? NOT_ONESELF : NOT_ONESELF_ALONE
      )
    }

    // Looked up first, or this would lock the accounts of any stranger
    const person = await findMemberById(member, safeId(userId), client)
    if (!person || !(await endMembership({ ...member, id: person.id }, client))) {
      throw new HouseholdException('household', NO_MEMBER)
    }

    return { household, person }
  }

  return retryDeadlocks(() => db.transaction(attempt))
}

/** PostgreSQL has the last word on the owner. This gives its refusal in ours. */
export function asOwnerStays(error: unknown): unknown {
  const { constraint } = (error ?? {}) as { constraint?: string }

  return constraint === 'household_members_owner_stays'
    ? new HouseholdException('household', OWNER_STAYS)
    : error
}

export type BeforeLeaving = {
  /** Open loans that they added, and that nobody who stays can see */
  hiddenLoans: number
  /** Whether a cost that is still to be paid is set to an account of theirs */
  hasScheduledCosts: boolean
}

/** What someone should know before they leave. For themselves only: the loans are private. */
export async function beforeLeaving(member: Member): Promise<BeforeLeaving> {
  return {
    hiddenLoans: await countLoansLostWith(member),
    hasScheduledCosts: await isAccountPlanned(member),
  }
}

/**
 * Ends a membership without asking who may. Returns false if they were no member, and
 * then changes nothing in the membership.
 */
export async function endMembership(
  member: Member,
  client: TransactionClientContract
): Promise<boolean> {
  for (;;) {
    const attempt = await client.transaction()
    try {
      const ended = await tryToEnd(member, attempt)
      if (ended === 'again') {
        await attempt.rollback()
        continue
      }
      await attempt.commit()
      return ended
    } catch (error) {
      if (!attempt.isCompleted) await attempt.rollback()
      throw error
    }
  }
}

/**
 * One attempt, in a savepoint. "again" means that a cost was given to them after this
 * had looked for those. It must not be locked now: whoever holds it may be waiting for
 * the membership or an account. So all locks have to go, and it comes first next time.
 */
async function tryToEnd(
  { id: userId, householdId }: Member,
  client: TransactionClientContract
): Promise<boolean | 'again'> {
  await releaseScheduledItems({ id: userId, householdId }, client)
  await Account.query({ client })
    .where({ userId })
    .orWhereIn(
      'id',
      client
        .from('account_permissions')
        .select('account_id')
        .where({ household_id: householdId, user_id: userId })
    )
    .orderBy('id')
    .forUpdate()
  await client.rawQuery('select id from users where id = ? for no key update', [userId])

  const membership = await HouseholdMember.query({ client })
    .where({ householdId, userId })
    .whereNull('leftAt')
    .forUpdate()
    .first()
  if (!membership) return false

  // With the membership locked, no other can be saved
  if (await hasScheduledItems({ id: userId, householdId }, client)) return 'again'

  await membership.merge({ leftAt: DateTime.now() }).save()
  return true
}
