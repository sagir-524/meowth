import User from '#models/user'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import db from '@adonisjs/lucid/services/db'
import { addBuiltInCategories } from '#services/planning/category_service'
import { endMembership } from '#services/households/leaving_service'
import type { Member } from '#services/households/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'

let numbers = 0

type PersonFields = Partial<Pick<User, 'fullName' | 'email' | 'password' | 'emailVerifiedAt'>> & {
  /** Which household they join. Everyone shares one by default. Null for none. */
  household?: Household | null
}

/**
 * A person who can sign in with "password". They have no cash account, which
 * only the household service gives them. Their address is confirmed, unless
 * "emailVerifiedAt" is null.
 */
export async function createPerson({ household, ...fields }: PersonFields = {}) {
  const person = await User.create({
    fullName: 'Ledger',
    email: `ledger${++numbers}@example.com`,
    password: 'password',
    emailVerifiedAt: DateTime.now(),
    ...fields,
  })
  if (household === null) return person

  return enter(
    person,
    household ?? (await Household.query().orderBy('id').first()) ?? (await addHousehold(person))
  )
}

/** The household that people share by default, created with its owner if needed */
export async function defaultHousehold(): Promise<Household> {
  const found = await Household.query().orderBy('id').first()
  if (found) return found

  const person = await createPerson()
  return Household.findOrFail(person.currentHouseholdId!)
}

/** The default household, for services that need no person */
export async function inDefaultHousehold() {
  const { id } = await defaultHousehold()

  return { householdId: id }
}

/**
 * The first person in the default household, who has the accounts that tests make
 * without saying whose they are
 */
export async function firstMember(): Promise<Member> {
  const { id: householdId, ownerId } = await defaultHousehold()

  return { id: ownerId, householdId }
}

/** A household with its built-in categories, as the app creates them, but nobody in it */
async function addHousehold(owner: User, name = 'Home') {
  // Not in a transaction of its own: inside a test's global one, it would wait
  // for any savepoint the test has open
  const household = await Household.create({ name, ownerId: owner.id })
  await addBuiltInCategories({ householdId: household.id }, db.connection())

  return household
}

/**
 * A household apart from the one people share by default, with its owner. Add
 * more people with "createPerson({ household })". Create the default one first,
 * for example with "createPerson()", or this one is taken for it.
 */
export async function createOtherHousehold(name = 'Other') {
  const owner = await createPerson({ household: null })
  const household = await addHousehold(owner, name)

  return { household, owner: await enter(owner, household) }
}

/** Adds someone to one more household, and opens it for them */
export async function enter(person: User, { id: householdId }: Household) {
  await HouseholdMember.create({ householdId, userId: person.id })

  return person.merge({ currentHouseholdId: householdId }).save()
}

/**
 * Ends someone's membership as the app does: of the household they have open, or of the
 * one of the member given. A person is read again, as another household is then open.
 */
export async function leave(
  person: User | Member,
  options: { client?: TransactionClientContract } = {}
) {
  const member = 'householdId' in person ? person : memberFor(person)
  const end = (client: TransactionClientContract) => endMembership(member, client)

  const wasMember = await (options.client ? end(options.client) : db.transaction(end))
  if (!wasMember) throw new Error('This person is not in this household')
  if ('refresh' in person) await person.refresh()
}

/** What services take: the person in the household they have open */
export const memberFor = ({ id, currentHouseholdId }: User): Member => ({
  id,
  householdId: currentHouseholdId!,
})

/** For tests that commit: deletes people with the households they own */
export async function removePeople(...ids: number[]) {
  await Household.query().whereIn('ownerId', ids).delete()
  await User.query().whereIn('id', ids).delete()
}
