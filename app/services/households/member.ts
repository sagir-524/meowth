/**
 * A person in one household they belong to. Services that read or write
 * household data take it, so that they never do so without a household.
 */
export type Member = { id: number; householdId: number }

/** For services that need only the household, such as the worker's, which has no person */
export type HouseholdRef = Pick<Member, 'householdId'>

/** For what belongs to the person, whichever household is open */
export type PersonRef = Pick<Member, 'id'>
