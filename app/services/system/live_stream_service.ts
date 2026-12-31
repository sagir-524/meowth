import User from '#models/user'
import logger from '@adonisjs/core/services/logger'
import { onClosing, publishClosing } from '#services/system/stream_messages'
import type { ServerResponse } from 'node:http'

/**
 * The live streams this web server holds open, so that they can be ended when
 * their person should no longer get messages. A closed stream is opened again
 * by the browser, and only a signed-in one gets through.
 */

/** How often open streams are checked against password changes */
const CHECK_EVERY = 30_000

type Stream = { userId: number; password: string; response: ServerResponse }

const streams = new Set<Stream>()
let timer: NodeJS.Timeout | undefined

export function trackStream(user: User, response: ServerResponse) {
  const stream = { userId: user.id, password: user.password, response }
  streams.add(stream)
  timer ??= setInterval(() => {
    closeOutdatedStreams().catch((error) => {
      logger.warn({ err: error }, 'Could not check the open live streams')
    })
  }, CHECK_EVERY).unref()

  response.once('close', () => {
    streams.delete(stream)
    if (streams.size === 0) {
      clearInterval(timer)
      timer = undefined
    }
  })
}

/**
 * On logout: ends all of the person's streams, here at once and in the other web
 * processes through Redis. Other devices reconnect.
 */
export function closeStreamsOf(userId: number) {
  closeOwnStreamsOf(userId)
  publishClosing(userId)
}

/** For each web process: ends its streams of whoever logs out in another */
export function followClosings() {
  onClosing(closeOwnStreamsOf)
}

function closeOwnStreamsOf(userId: number) {
  for (const stream of streams) {
    if (stream.userId === userId) stream.response.destroy()
  }
}

/**
 * Ends the streams of anyone whose password changed since they opened, or who
 * is gone. "closeStreamsOf" ends them at once, but its message is lost while
 * Redis is down, so this asks the database.
 */
export async function closeOutdatedStreams() {
  if (streams.size === 0) return

  const open = [...streams]
  const users = await User.findMany([...new Set(open.map((stream) => stream.userId))])
  const passwords = new Map(users.map((user) => [user.id, user.password]))

  for (const stream of open) {
    if (passwords.get(stream.userId) !== stream.password) stream.response.destroy()
  }
}
