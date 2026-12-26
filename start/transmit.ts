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
import { ALERT_CHANNEL } from '#services/alert_text'

transmit.registerRoutes((route) => {
  route.use(middleware.liveAuth())
})

// The household shares everything, so there is one channel for all who are signed in
transmit.authorize(ALERT_CHANNEL, (ctx) => ctx.auth.use('web').isAuthenticated)

// Or the server would wait for the open streams and never stop. Hooks run newest
// first, so this one is added once the server's own "close" hook is in place
app.ready(() => {
  app.terminating(() => transmit.closeAllStreams())
})
