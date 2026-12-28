import User from '#models/user'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import db from '@adonisjs/lucid/services/db'
import { createCashAccountFor } from '#services/accounts'
import { addBuiltInCategories } from '#services/categories'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Households, who belongs to them, and which one a person has open. A person
 * can belong to several, and has one open at a time, on all their devices.
 *
 * Creating and joining lock the person's row "for update" first, so that two
 * requests at once cannot both give them a cash account.
 */

/**
 * A person in one household they belong to. Services that read or write
 * household data take it, so that they never do so without a household.
 */
export type Member = { id: number; householdId: number }

/** For services that need only the household, such as the worker's, which has no person */
export type HouseholdRef = Pick<Member, 'householdId'>

/** For what belongs to the person, whichever household is open */
export type PersonRef = Pick<Member, 'id'>

/** "name" is the one typed to delete it. "household" means the household itself. */
export type HouseholdField = 'household' | 'name'

/** Thrown for input that breaks a business rule. The message can be shown to people. */
export class HouseholdError extends Error {
  name = 'HouseholdError'

  constructor(
    readonly field: HouseholdField,
    message: string
  ) {
    super(message)
  }
}

type UserRef = { id: number }
type Options = { client?: TransactionClientContract }

const MAX_ID = 2_147_483_647

/** How many households a person can create. Joining others is not limited. */
export const MAX_HOUSEHOLDS = 5

const UNVERIFIED = 'Confirm your email address first'

/** Adds a household that belongs to this person, with its built-in categories, and opens it */
export async function createHousehold(
  input: { name: string },
  user: UserRef,
  { client }: Options = {}
): Promise<Household> {
  return (client ?? db).transaction(async (trx) => {
    const person = await lockUser(user, trx)
    if (!person.emailVerifiedAt) throw new HouseholdError('household', UNVERIFIED)
    // Counted after the lock, so that it includes what the lock waited for. The
    // owner is the only record of who created a household. One that is passed on to
    // them counts too, but is never refused ("passing_on.ts").
    const owned = await Household.query({ client: trx }).where('ownerId', person.id)
    if (owned.length >= MAX_HOUSEHOLDS) {
      throw new HouseholdError(
        'household',
        `You have created ${MAX_HOUSEHOLDS} households, which is the most you can. You can still join others by invitation`
      )
    }
    const household = await Household.create(
      { name: input.name.trim(), ownerId: person.id },
      { client: trx }
    )
    await addBuiltInCategories({ householdId: household.id }, trx)
    await enter(person, household, trx)

    return household
  })
}

/**
 * Adds a person to a household, and opens it for them. Joining again only opens it.
 * Someone who had left is the same member again, but without the rights on accounts
 * that they had or gave.
 */
export async function joinHousehold(
  householdId: number,
  user: UserRef,
  { client }: Options = {}
): Promise<Household> {
  return (client ?? db).transaction(async (trx) => {
    const person = await lockUser(user, trx)
    if (!person.emailVerifiedAt) throw new HouseholdError('household', UNVERIFIED)
    const household = await Household.query({ client: trx })
      .where('id', safeId(householdId))
      .first()
    if (!household) throw new HouseholdError('household', 'This household does not exist')
    await enter(person, household, trx)

    return household
  })
}

/** Opens another of the person's households */
export async function switchHousehold(householdId: number, user: UserRef): Promise<Household> {
  return db.transaction(async (trx) => {
    const person = await lockUser(user, trx)
    const household = await householdQuery(user, trx)
      .where('households.id', safeId(householdId))
      .first()
    // The same words for one that does not exist, which is nobody else's business
    if (!household) {
      throw new HouseholdError('household', 'You do not belong to this household')
    }

    await person.merge({ currentHouseholdId: household.id }).save()
    return household
  })
}

/**
 * Locks a household for whatever ends a membership, changes its owner or deletes it, before any
 * other lock. "for no key update", as every write refers to the household, and none of
 * them has to wait for this. Those who need its owner to stay the same lock it "for
 * share" (invitations.ts), which does wait.
 */
export async function lockHousehold(
  { householdId }: HouseholdRef,
  client: TransactionClientContract
): Promise<Household> {
  await client.rawQuery('select id from households where id = ? for no key update', [householdId])
  const household = await Household.find(householdId, { client })
  if (!household) throw new HouseholdError('household', 'This household does not exist')

  return household
}

/** The households a person belongs to, the one they joined first at the top */
export async function householdsOf(user: UserRef): Promise<Household[]> {
  return householdQuery(user)
}

/**
 * The person as a member of the household they have open, or of the given one if
 * they belong to that. When none is open it is the one they joined first. Null
 * for someone without a household.
 */
export async function findMember(user: UserRef, householdId?: number): Promise<Member | null> {
  const memberships = await HouseholdMember.query()
    .join('users', 'users.id', 'household_members.user_id')
    .where('household_members.user_id', user.id)
    .whereNull('household_members.left_at')
    .orderByRaw(
      `household_members.household_id = ? desc,
        household_members.household_id is not distinct from users.current_household_id desc,
        household_members.id`,
      [safeId(householdId)]
    )
    .select('household_members.*')
    .limit(1)
  const [membership] = memberships

  return membership ? { id: user.id, householdId: membership.householdId } : null
}

/** Makes someone a member if they are not, and opens the household for them */
async function enter(person: User, household: Household, client: TransactionClientContract) {
  const membership = await HouseholdMember.query({ client })
    .where({ userId: person.id, householdId: household.id })
    .first()

  if (!membership) {
    await HouseholdMember.create({ householdId: household.id, userId: person.id }, { client })
  } else if (membership.leftAt) {
    await membership.merge({ leftAt: null }).save()
  }
  // Nobody can enter money without an account, and everyone has some cash. Not by their
  // households, as nothing is left of one that was deleted
  const account = await client.from('accounts').where('user_id', person.id).select('id').first()
  if (!account) await createCashAccountFor(person, client)

  await person.merge({ currentHouseholdId: household.id }).save()
}

function householdQuery(user: UserRef, client?: TransactionClientContract) {
  return Household.query({ client })
    .join('household_members', 'household_members.household_id', 'households.id')
    .where('household_members.user_id', user.id)
    .whereNull('household_members.left_at')
    .orderBy('household_members.id')
    .select('households.*')
}

function lockUser({ id }: UserRef, client: TransactionClientContract) {
  return User.query({ client }).where('id', id).whereNull('deletedAt').forUpdate().firstOrFail()
}

/** An id that does not fit the column would be a database error, so it finds nothing */
export function safeId(id: number | undefined) {
  return Number.isInteger(id) && id! > 0 && id! <= MAX_ID ? id! : 0
}
