import { trackStream } from '#services/system/live_stream_service'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Sign-in for the live channel and the unread count. A signed-out request gets
 * a plain 401: a redirect to the login page is no use to an event stream.
 */
export default class LiveAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    // Silent auth has looked already. Looking again could use "Remember me".
    const guard = ctx.auth.use('web')
    if (!guard.isAuthenticated) {
      return ctx.response.unauthorized({ errors: [{ message: 'Unauthorized access' }] })
    }

    if (ctx.route?.pattern === '/__transmit/events') {
      if (typeof ctx.request.input('uid') !== 'string') return ctx.response.badRequest()

      trackStream(guard.user!, ctx.response.response)
    }

    return next()
  }
}
