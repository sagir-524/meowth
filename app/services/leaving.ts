import Account from '#models/account'
import HouseholdMember from '#models/household_member'
import { DateTime } from 'luxon'
import { releaseScheduledItems } from '#services/scheduled_items'
import type { Member } from '#services/households'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * The end of a membership, however it comes about. It only does what the database
 * needs. Whether someone may leave or be removed is for the caller to decide, before.
 *
 * Their row stays, with "left_at" (see "household_members.ts"). PostgreSQL then removes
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
 */

/** Returns false if they were no member, and then changes nothing in the membership */
export async function endMembership(
  { id: userId, householdId }: Member,
  client: TransactionClientContract
): Promise<boolean> {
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

  await membership.merge({ leftAt: DateTime.now() }).save()
  // Those that were saved while this waited for the locks. There can be no more now
  await releaseScheduledItems({ id: userId, householdId }, client)

  return true
}
