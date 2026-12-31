/*
|--------------------------------------------------------------------------
| Live channel
|--------------------------------------------------------------------------
|
| The routes of the server-sent events, and who may listen. Only the web
| server and tests load this file.
|
*/

import app from '@adonisjs/core/services/app'
import transmit from '@adonisjs/transmit/services/main'
import { middleware } from '#start/kernel'
import { alertChannel } from '#services/alerts/alert_text'
import { followClosings } from '#services/system/live_stream_service'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Everyone has one channel, with their own alerts, and may use no other. The name
 * is compared as a whole, not with "transmit.authorize": that allows a channel it
 * has no rule for, and its patterns take "alerts/1/" for "alerts/1".
 */
function ownChannelOnly({ auth, request, response, route }: HttpContext, next: NextFn) {
  // Opening the stream names no channel yet
  if (route?.pattern === '/__transmit/events') return next()

  const isOwn = request.input('channel') === alertChannel(auth.use('web').user!.id)

  return isOwn ? next() : response.forbidden({ errors: [{ message: 'Not your channel' }] })
}

transmit.registerRoutes((route) => {
  route.use([middleware.liveAuth(), ownChannelOnly])
})

followClosings()

// Or the server would wait for the open streams and never stop. Hooks run newest
// first, so this one is added once the server's own "close" hook is in place
app.ready(() => {
  app.terminating(() => transmit.closeAllStreams())
})
