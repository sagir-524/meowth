import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Answers "GET /health" for the container's health check. It is a server
 * middleware that goes first, not a route, because every route runs the session,
 * CSRF and "Remember me" middleware: each check would save a session in Redis
 * and set cookies.
 *
 * It only says that the process serves requests. PostgreSQL and Redis are left
 * out on purpose: the app reconnects by itself, and restarting it would not
 * bring either of them back.
 */
export default class HealthMiddleware {
  async handle({ request, response }: HttpContext, next: NextFn) {
    if (request.url() !== '/health' || !['GET', 'HEAD'].includes(request.method())) return next()

    response.header('cache-control', 'no-store')
    response.send({ status: 'ok' })
  }
}
