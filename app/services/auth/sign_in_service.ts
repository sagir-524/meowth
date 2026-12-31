import User from '#models/user'
import { createHash } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import { recogniseDevice } from '#services/alerts/push_subscription_service'

/**
 * The only way to sign someone in. Everything that has to happen when a session
 * starts is here.
 */

/** Pages that a signed-out person can be sent back to. Only the server names one. */
export type ReturnRoute = 'email_verification.confirm' | 'invitation_answers.show'

const RETURN_TO = 'return_to'
/** Which password a session was started with */
const PASSWORD = 'password_stamp'

/**
 * Starts a session under a new id, and gives the route to go on to: the one that
 * asked for the sign-in, or the dashboard.
 */
export async function signIn(
  ctx: HttpContext,
  user: User,
  { remember = false }: { remember?: boolean } = {}
): Promise<ReturnRoute | 'dashboard'> {
  // Also gives the session a new id
  await ctx.auth.use('web').login(user, remember)
  await settleSession(ctx, user)

  return ctx.session.pull(RETURN_TO, null) ?? 'dashboard'
}

/** What every new session needs, also one that "Remember me" has started */
export async function settleSession(ctx: HttpContext, user: User): Promise<void> {
  // Lets a password reset find and end it
  await ctx.session.tag(String(user.id))

  // The password may have been reset since it was checked, or the login deleted. That
  // could not see this session and its "Remember me" token then, so they end here
  const current = await User.find(user.id)
  if (!current || current.deletedAt || current.password !== user.password) {
    await db.from('remember_me_tokens').where('tokenable_id', user.id).delete()
    return ctx.auth.use('web').logout()
  }

  ctx.session.put(PASSWORD, stampOf(user))
  await recogniseDevice(ctx, user)
}

/**
 * False for a session that was started before the password changed or the login was
 * deleted. Both destroy those, and this refuses any that they did not reach.
 */
export function isCurrentSession({ session }: HttpContext, user: User): boolean {
  return !user.deletedAt && session.get(PASSWORD) === stampOf(user)
}

const stampOf = ({ password }: User) => createHash('sha256').update(password).digest('hex')

/** Whoever signs in next in this browser goes on to this page */
export function returnAfterSignIn({ session }: HttpContext, route: ReturnRoute): void {
  session.put(RETURN_TO, route)
}

export function returnRoute({ session }: HttpContext): ReturnRoute | null {
  return session.get(RETURN_TO, null)
}
