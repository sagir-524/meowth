import type User from '#models/user'
import type { HttpContext } from '@adonisjs/core/http'
import { recogniseDevice } from '#services/push_subscriptions'

/**
 * The only way to sign someone in. Everything that has to happen when a session
 * starts is here.
 */

/** Pages that a signed-out person can be sent back to. Only the server names one. */
export type ReturnRoute = 'email_verification.confirm'

const RETURN_TO = 'return_to'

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
  await recogniseDevice(ctx, user)
}

/** Whoever signs in next in this browser goes on to this page */
export function returnAfterSignIn({ session }: HttpContext, route: ReturnRoute): void {
  session.put(RETURN_TO, route)
}

export function returnRoute({ session }: HttpContext): ReturnRoute | null {
  return session.get(RETURN_TO, null)
}
