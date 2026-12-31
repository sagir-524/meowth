import type User from '#models/user'
import type Household from '#models/household'
import Invitation from '#models/invitation'
import db from '@adonisjs/lucid/services/db'
import { findMemberById } from '#services/households/household_member_service'
import { lockHousehold } from '#services/households/household_service'
import { safeId } from '#utils/ids'
import type { Member } from '#services/households/member'
import HouseholdException from '#exceptions/household_exception'

/**
 * Passing a household on to another member. The owner before stays a member, with the
 * same rights on accounts as before.
 *
 * It never asks how many households the new owner has. "MAX_HOUSEHOLDS" only stops them
 * from creating more, as a refusal here would tell how many they own elsewhere.
 *
 * Locking: the household first, which whatever ends a membership does too, so the new
 * owner cannot leave meanwhile. Then the invitations. Whoever writes or answers one
 * holds the household "for share" before it, so none is left with the owner before. It
 * locks no accounts and no people, so nobody who holds one of these waits for one of those.
 */

const NOT_OWNER = 'Only the owner of this household can pass it on'
const IS_OWNER = 'This household is yours already'
const NO_MEMBER = 'This person is not in this household'

export async function passOnHousehold(
  userId: number,
  member: Member
): Promise<{ household: Household; person: User }> {
  return db.transaction(async (client) => {
    const household = await lockHousehold(member, client)
    if (household.ownerId !== member.id) throw new HouseholdException('household', NOT_OWNER)
    if (userId === member.id) throw new HouseholdException('household', IS_OWNER)

    const person = await findMemberById(member, safeId(userId), client)
    if (!person) throw new HouseholdException('household', NO_MEMBER)
    await household.merge({ ownerId: person.id }).save()

    // Those that are too old as well, as the new owner can send them again
    const unanswered = await Invitation.query({ client })
      .where({ householdId: household.id })
      .whereNull('outcome')
      .orderBy('id')
      .forUpdate()
    for (const invitation of unanswered) await invitation.merge({ invitedBy: person.id }).save()

    return { household, person }
  })
}
