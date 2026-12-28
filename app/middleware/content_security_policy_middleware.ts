import { contentSecurityPolicy } from '#config/shield'
import encryption from '@adonisjs/core/services/encryption'
import ShieldMiddleware from '@adonisjs/shield/shield_middleware'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import edge from 'edge.js'

/**
 * Sends the Content-Security-Policy with a new nonce for each answer. It is
 * shield's, but as a server middleware: router middleware does not run for an
 * address that no route has, and its 404 page needs the header too.
 */
export default class ContentSecurityPolicyMiddleware {
  #shield = new ShieldMiddleware(
    {
      csp: contentSecurityPolicy,
      csrf: { enabled: false },
      xFrame: { enabled: false },
      hsts: { enabled: false },
      contentTypeSniffing: { enabled: false },
    },
    encryption.use(),
    edge
  )

  handle(ctx: HttpContext, next: NextFn) {
    return this.#shield.handle(ctx, async () => {
      await next()
    })
  }
}
