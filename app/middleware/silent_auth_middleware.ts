import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { isQuietRequest } from '#middleware/quiet_session_middleware'
import { recogniseDevice } from '#services/push_subscriptions'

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

    /**
     * A "Remember me" cookie just started a new session. Tag it, so that a
     * password reset can end it.
     */
    if (guard.viaRemember && guard.user) {
      await ctx.session.tag(String(guard.user.id))
      await recogniseDevice(ctx, guard.user)
    }

    return next()
  }
}
