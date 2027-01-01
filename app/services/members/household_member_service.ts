import User from '#models/user'
import Household from '#models/household'
import db from '@adonisjs/lucid/services/db'
import HouseholdMember from '#models/household_member'
import type { HouseholdRef, Member, PersonRef } from '#services/members/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'

/**
 * Who belongs to a household. Nearly every other area asks this, so the files in
 * this folder import no service of another one.
 *
 * A member is someone who has not left. Whoever left is a "former member": their row
 * stays, with "left_at", so that old entries keep naming a real person. That name is
 * all that is left of them there. So every query on "household_members" has to say
 * "left_at is null", and is best made here.
 */

/**
 * The ids of the current members, for "whereIn". The accounts of a household are those
 * they own, so to it the accounts of former members do not exist.
 */
export function memberIds({ householdId }: HouseholdRef) {
  return db
    .from('household_members')
    .select('user_id')
    .where('household_id', householdId)
    .whereNull('left_at')
}

/** The ids of those who have left the household, for "whereIn" */
export function formerMemberIds({ householdId }: HouseholdRef) {
  return db
    .from('household_members')
    .select('user_id')
    .where('household_id', householdId)
    .whereNotNull('left_at')
}

/** The ids of the households that someone belongs to now, for "whereIn" */
export function householdIdsOf({ id }: PersonRef) {
  return db
    .from('household_members')
    .select('household_id')
    .where('user_id', id)
    .whereNull('left_at')
}

/**
 * Whether someone belongs to the household, for a write that names them. The id has to
 * fit the column ("isId"). They cannot leave until the transaction ends, so that
 * PostgreSQL does not refuse the row later. Call it with the accounts and the category
 * locked, as this lock comes after those.
 */
export async function isMember(
  { householdId }: HouseholdRef,
  userId: number,
  client: TransactionClientContract
): Promise<boolean> {
  const member = await HouseholdMember.query({ client })
    .where({ householdId, userId })
    .whereNull('leftAt')
    .forShare()
    .first()

  return member !== null
}

/**
 * "isMember" for several people at once, also about whoever acts. Gives the ids of those
 * who belong to the household. All of them, former members too, stay what they are until
 * the transaction ends.
 *
 * It locks the people and then their memberships, each by id, as "endMembership" does
 * (app/services/households/leaving_service.ts). The other way round, the two would wait for each other. So
 * hold no membership when you call it, and every account that the write needs. The ids
 * have to fit the column.
 */
export async function lockMembers(
  { householdId }: HouseholdRef,
  userIds: number[],
  client: TransactionClientContract
): Promise<Set<number>> {
  await client.rawQuery('select id from users where id = any(?) order by id for share', [userIds])
  const members = await HouseholdMember.query({ client })
    .where({ householdId })
    .whereIn('userId', userIds)
    .whereNull('leftAt')
    .orderBy('userId')
    .forShare()

  return new Set(members.map(({ userId }) => userId))
}

/** Their ids at this moment, for whom an alert of the household is saved */
export async function findMemberIds(
  { householdId }: HouseholdRef,
  client: TransactionClientContract
): Promise<number[]> {
  const members = await HouseholdMember.query({ client })
    .where({ householdId })
    .whereNull('leftAt')
    .orderBy('userId')
  return members.map(({ userId }) => userId)
}

/**
 * The people of a household, for filters and for naming the owners of accounts. None of
 * them has left, which "isFormer" can be asked too.
 */
export function membersOf(
  household: HouseholdRef,
  client?: TransactionClientContract
): Promise<User[]> {
  return User.query({ client })
    .whereIn('id', memberIds(household))
    .select('*')
    .select(db.raw('false as "isFormer"'))
    .orderBy('id')
}

/** One of its people. Null for anyone else. The id has to fit the column ("safeId"). */
export function findMemberById(
  household: HouseholdRef,
  id: number,
  client: TransactionClientContract
): Promise<User | null> {
  return User.query({ client }).whereIn('id', memberIds(household)).where('id', id).first()
}

/**
 * Whether someone owns the household. Each service that only answers an owner asks this
 * itself, so give it the household if that is loaded already ("known").
 */
export async function isOwner(
  { id, householdId }: Member,
  { known, client }: { known?: Household; client?: TransactionClientContract } = {}
): Promise<boolean> {
  const household =
    known?.id === householdId ? known : await Household.find(householdId, { client })

  return household?.ownerId === id
}

/**
 * For people who are loaded because an old row names them: also says whether each has
 * left the household, for "isFormer". Use it to preload them.
 */
export function withFormer(
  people: ModelQueryBuilderContract<typeof User>,
  { householdId }: HouseholdRef
) {
  return people.select('users.*').select(
    db.raw(
      `exists (
        select 1 from household_members as membership
        where membership.household_id = ? and membership.user_id = users.id
          and membership.left_at is not null
      ) as "isFormer"`,
      [householdId]
    )
  )
}

/** Whether someone has left the household that "withFormer" or "membersOf" was given */
export function isFormer({ $extras }: User): boolean {
  // A missing answer must not pass for "no"
  if (typeof $extras.isFormer !== 'boolean') {
    throw new Error('Load this person with "withFormer" first')
  }

  return $extras.isFormer
}
