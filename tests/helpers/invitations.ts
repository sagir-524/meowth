import type User from '#models/user'
import type Household from '#models/household'
import { invite } from '#services/households/invitation_service'
import { laterWorkSettled } from '#services/system/after_answer_service'
import { mailsSettled } from '#services/mail/mail_service'
import { pushesSettled } from '#services/alerts/push_delivery_service'

export const IP = '203.0.113.50'

/**
 * For the end of a test, before its rollback: people are told of invitations and
 * answers after the request
 */
export async function invitationsSettled() {
  await laterWorkSettled()
  await mailsSettled()
  await pushesSettled()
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
