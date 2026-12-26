import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Requests that a screen makes by itself: the live stream and its
 * subscriptions, and the unread count. They only read the session.
 */
export function isQuietRequest({ route }: HttpContext) {
  const pattern = route?.pattern ?? ''
  return pattern.startsWith('/__transmit/') || pattern === '/notifications/unread'
}

/**
 * For quiet requests, the session is never saved. So they do not keep an idle
 * person signed in, use up the flash message of a page that is on its way, or
 * write over what another request has just saved.
 */
export default class QuietSessionMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (isQuietRequest(ctx)) {
      ctx.session.commit = async () => {}
      // Reading a session takes the flash messages out of it. A store that hands
      // out its own copy, as the tests' one does, needs them put back.
      if (!ctx.session.flashMessages.isEmpty) {
        ctx.session.put(ctx.session.flashKey, ctx.session.flashMessages.all())
      }
    }

    return next()
  }
}
