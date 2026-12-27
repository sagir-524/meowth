import type { HttpContext } from '@adonisjs/core/http'
import { hashToken } from '#services/email_tokens'
import { invitationOfLink, statusOf } from '#services/invitations'
import { returnRoute } from '#services/sign_in'

/**
 * The invitation whose link this browser opened last. Only the hash of its token
 * is kept, in the session, where it stays through signing in, registering and
 * logging out.
 */
const LINK = 'invitation_link'

/** Anything that is not a token gives a hash that no invitation has */
export function keepInvitationLink({ session }: HttpContext, token: unknown): void {
  session.put(LINK, hashToken(typeof token === 'string' ? token : ''))
}

export function invitationLink({ session }: HttpContext): string | null {
  return session.get(LINK, null)
}

/** The invited address, for someone who signs in or registers to answer */
export async function invitedAddress(ctx: HttpContext): Promise<string | null> {
  if (returnRoute(ctx) !== 'invitation_answers.show') return null
  const invitation = await invitationOfLink(invitationLink(ctx))

  return invitation && statusOf(invitation) === 'open' ? invitation.email : null
}
