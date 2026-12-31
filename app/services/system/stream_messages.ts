import env from '#start/env'
import redis from '@adonisjs/redis/services/main'
import logger from '@adonisjs/core/services/logger'
import { setTimeout } from 'node:timers/promises'

/**
 * Tells every web process whose live streams have to end, through Redis. Not
 * through Transmit, whose messages only reach browsers, never the server's code.
 */

/**
 * ioredis does not put its key prefix on channel names, and they are shared by
 * all databases, so without it other apps and the test suites would hear this
 */
const CHANNEL = `${env.get('REDIS_KEY_PREFIX')}streams::close`

/** How long a process that stops waits for Redis to take its last messages */
const LAST_WORDS = 2000

const publishing = new Set<Promise<void>>()
let leaving = false

/** Is not waited for, and never throws. Without Redis it goes out once that is back. */
export function publishClosing(userId: number): void {
  const work: Promise<void> = redis
    .connection('live')
    .publish(CHANNEL, String(userId))
    .then(() => {})
    .catch((error) => {
      logger.warn({ err: error, userId }, 'Could not tell other processes to end live streams')
    })
    .finally(() => publishing.delete(work))
  publishing.add(work)
}

/** Calls back for each person published by any process, this one included */
export function onClosing(close: (userId: number) => void): void {
  redis.connection('live').subscribe(
    CHANNEL,
    (message: string) => {
      const userId = /^[1-9]\d*$/.test(message) ? Number(message) : 0
      if (Number.isSafeInteger(userId) && userId > 0) close(userId)
    },
    {
      onSubscription() {},
      onError(error) {
        if (!leaving) logger.error({ err: error }, 'Cannot hear which live streams have to end')
      },
    }
  )
}

/**
 * Closes the connection, or a command would never end while Redis is down: what
 * waits for it has no limit of tries.
 */
export async function leaveClosings(): Promise<void> {
  leaving = true
  if (publishing.size > 0) {
    await Promise.race([Promise.all(publishing), setTimeout(LAST_WORDS, null, { ref: false })])
  }
  await redis.activeConnections.live?.disconnect()
}
