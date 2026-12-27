import type User from '#models/user'
import type Household from '#models/household'
import { invite } from '#services/invitations'
import { laterWorkSettled } from '#services/after_answer'
import { mailsSettled } from '#services/mails'

export const IP = '203.0.113.50'

/** For the end of a test: invitations are mailed after their request was answered */
export async function invitationsSettled() {
  await laterWorkSettled()
  await mailsSettled()
}

/** Invites an address as the owner of a household, and waits for the mail */
export async function inviteTo(household: Household, email: string, ip = IP) {
  const member = { id: household.ownerId, householdId: household.id }
  const invitation = await invite(email, member, ip, Promise.resolve())
  await invitationsSettled()

  return invitation
}

export const ownerOf = ({ id, ownerId }: Household) => ({ id: ownerId, householdId: id })

export const memberIn = ({ id }: User, household: Household) => ({
  id,
  householdId: household.id,
})
