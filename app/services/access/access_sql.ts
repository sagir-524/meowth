import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import type { Member } from '#services/members/member'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import db from '@adonisjs/lucid/services/db'
import { memberIds } from '#services/members/household_member_service'

/** The pieces of SQL that the rules of this folder share. Nothing else imports them. */

/** A current member of the household of the loan */
export const IS_MEMBER = (person: string) => `exists (
  select 1 from household_members as present
  where present.household_id = loans.household_id and present.user_id = ${person}
    and present.left_at is null
)`

/** The entry "used" is on an account of this person. It has only one. */
export const ON_OWN_ACCOUNT = (person: string) =>
  `${person} in (used.from_owner_id, used.to_owner_id)`

/** A query of either kind, or the one a relation is loaded or searched with */
export type Conditions = DatabaseQueryBuilderContract | ModelQueryBuilderContract<any>

/**
 * The accounts of the household's current members, with what the member was given on
 * each. None at all for someone who has left since "Member" was made for them.
 */
export function reachable({ id, householdId }: Member, client?: QueryClientContract) {
  return (client ?? db)
    .from('accounts')
    .whereIn('accounts.user_id', memberIds({ householdId }))
    .whereExists(memberIds({ householdId }).where('user_id', id))
    .leftJoin('account_permissions as given', (join) =>
      join
        .on('given.account_id', 'accounts.id')
        .andOnVal('given.household_id', householdId)
        .andOnVal('given.user_id', id)
    )
}

/**
 * Whether the member knows of an account of "reachable": their own, or one they were given
 * something on. There is no row of "given" with nothing allowed. Takes the id of the member.
 */
export const KNOWN = '(accounts.user_id = ? or given.id is not null)'

/** The rule itself, for "reachable" and "SEES_LOAN". It takes the id of the member. */
export function allowed(right: 'view' | 'spend' | 'manage', person = '?') {
  return `(accounts.user_id = ${person} or coalesce(given.can_${right}, false))`
}
