import User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import HouseholdMember from '#models/household_member'
import type { HouseholdRef } from '#services/households'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Who belongs to a household, for services that the households service itself
 * uses, so this file must not import it.
 */

/** Their ids, for "whereIn". The accounts of a household are those its members own. */
export function memberIds({ householdId }: HouseholdRef) {
  return db.from('household_members').select('user_id').where('household_id', householdId)
}

/** Their ids at this moment, for whom an alert of the household is saved */
export async function findMemberIds(
  { householdId }: HouseholdRef,
  client: TransactionClientContract
): Promise<number[]> {
  const members = await HouseholdMember.query({ client }).where({ householdId }).orderBy('userId')
  return members.map(({ userId }) => userId)
}

/** The people of a household, for filters and for naming the owners of accounts */
export function membersOf(
  household: HouseholdRef,
  client?: TransactionClientContract
): Promise<User[]> {
  return User.query({ client }).whereIn('id', memberIds(household)).orderBy('id')
}
