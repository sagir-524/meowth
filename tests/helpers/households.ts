import User from '#models/user'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import type { Member } from '#services/households'

let numbers = 0

type PersonFields = Partial<Pick<User, 'fullName' | 'email' | 'password'>> & {
  /** Which household they join. Everyone shares one by default. Null for none. */
  household?: Household | null
}

/**
 * A person who can sign in with "password". They have no cash account, which
 * only the household service gives them.
 */
export async function createPerson({ household, ...fields }: PersonFields = {}) {
  const person = await User.create({
    fullName: 'Ledger',
    email: `ledger${++numbers}@example.com`,
    password: 'password',
    ...fields,
  })
  if (household === null) return person

  return enter(
    person,
    household ??
      (await Household.query().orderBy('id').first()) ??
      (await Household.create({ name: 'Home', ownerId: person.id }))
  )
}

/**
 * A household apart from the one people share by default, with its owner. Add
 * more people with "createPerson({ household })". Create the default one first,
 * for example with "createPerson()", or this one is taken for it.
 */
export async function createOtherHousehold(name = 'Other') {
  const owner = await createPerson({ household: null })
  const household = await Household.create({ name, ownerId: owner.id })

  return { household, owner: await enter(owner, household) }
}

/** Adds someone to one more household, and opens it for them */
export async function enter(person: User, { id: householdId }: Household) {
  await HouseholdMember.create({ householdId, userId: person.id })

  return person.merge({ currentHouseholdId: householdId }).save()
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
