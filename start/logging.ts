/*
|--------------------------------------------------------------------------
| Request and query logs
|--------------------------------------------------------------------------
|
| Logs each finished request (info) and, only when NODE_ENV is "development",
| each database query (debug). The web server preloads this file and the worker
| imports it. Set LOG_LEVEL=info to hide the queries.
|
*/

import app from '@adonisjs/core/services/app'
import emitter from '@adonisjs/core/services/emitter'
import logger from '@adonisjs/core/services/logger'
import { milliseconds, visibleBindings, visibleUrl } from '#services/query_log'

emitter.on('http:request_completed', ({ ctx, duration }) => {
  const { request, response, route } = ctx
  const status = response.getStatus()
  // Files that Vite and "public" serve have no route, and a page loads hundreds
  if (!route && status < 400) return

  ctx.logger.info(
    {
      method: request.method(),
      // A query string can hold what someone searched for, or the token of a link
      url: visibleUrl(request.url(app.inDev)),
      route: route?.name ?? route?.pattern,
      status,
      duration_ms: milliseconds(duration),
      user_id: ctx.auth?.user?.id,
    },
    'Request completed'
  )
})

if (app.inDev) {
  // Lucid only reports queries while "debug" is on in config/database.ts
  emitter.on('db:query', (query) => {
    logger.debug(
      {
        sql: query.sql,
        bindings: visibleBindings(query),
        duration_ms: query.duration && milliseconds(query.duration),
        model: query.model,
        in_transaction: query.inTransaction,
      },
      'Database query'
    )
  })
}
