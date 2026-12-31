import env from '#start/env'
import { defineConfig } from '@adonisjs/redis'
import { type InferConnections } from '@adonisjs/redis/types'

const main = {
  host: env.get('REDIS_HOST'),
  port: env.get('REDIS_PORT'),
  password: env.get('REDIS_PASSWORD')?.release(),
  db: env.get('REDIS_DB') ?? 0,
  keyPrefix: env.get('REDIS_KEY_PREFIX'),
  retryStrategy(times: number) {
    // Never give up: the app must recover when Redis restarts.
    return Math.min(times * 50, 2000)
  },
}

const redisConfig = defineConfig({
  connection: 'main',

  connections: {
    /**
     * Default connection, also used by the session store, the rate limits and
     * the job queue.
     */
    main,

    /**
     * Messages between processes (app/services/system/stream_messages.ts). They wait
     * for Redis as long as it takes: a subscription that failed would not be
     * tried again. Connects on its first use, which most commands never make.
     */
    live: { ...main, maxRetriesPerRequest: null, lazyConnect: true },
  },
})

export default redisConfig

declare module '@adonisjs/redis/types' {
  export interface RedisConnections extends InferConnections<typeof redisConfig> {}
}
