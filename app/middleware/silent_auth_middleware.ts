import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { isQuietRequest } from '#middleware/quiet_session_middleware'
import { isCurrentSession, settleSession } from '#services/auth/sign_in_service'

/**
 * Silent auth middleware can be used as a global middleware to silent check
 * if the user is logged-in or not.
 *
 * The request continues as usual, even when the user is not logged-in.
 */
export default class SilentAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const guard = ctx.auth.use('web')
    // A "Remember me" sign-in writes to the session, which a quiet request
    // never saves. The next page the person opens does it instead.
    if (isQuietRequest(ctx) && !ctx.session.has(guard.sessionKeyName)) {
      return next()
    }

    await ctx.auth.check()

    // A "Remember me" cookie just started a new session
    if (guard.viaRemember && guard.user) await settleSession(ctx, guard.user)
    // The password was changed after this session started
    else if (guard.user && !isCurrentSession(ctx, guard.user)) await guard.logout()

    return next()
  }
}
