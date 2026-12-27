import User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import type { HouseholdRef } from '#services/households'

/**
 * Who belongs to a household, for services that the households service itself
 * uses, so this file must not import it.
 */

/** Their ids, for "whereIn". The accounts of a household are those its members own. */
export function memberIds({ householdId }: HouseholdRef) {
  return db.from('household_members').select('user_id').where('household_id', householdId)
}

/** The people of a household, for filters and for naming the owners of accounts */
export function membersOf(household: HouseholdRef): Promise<User[]> {
  return User.query().whereIn('id', memberIds(household)).orderBy('id')
}
