import env from '#start/env'
import { defineConfig } from '@adonisjs/redis'
import { type InferConnections } from '@adonisjs/redis/types'

const redisConfig = defineConfig({
  connection: 'main',

  connections: {
    /**
     * Default connection, also used by the session store, the rate limits and
     * the job queue.
     */
    main: {
      host: env.get('REDIS_HOST'),
      port: env.get('REDIS_PORT'),
      password: env.get('REDIS_PASSWORD')?.release(),
      db: env.get('REDIS_DB') ?? 0,
      keyPrefix: env.get('REDIS_KEY_PREFIX'),
      retryStrategy(times) {
        // Never give up: the app must recover when Redis restarts.
        return Math.min(times * 50, 2000)
      },
    },
  },
})

export default redisConfig

declare module '@adonisjs/redis/types' {
  export interface RedisConnections extends InferConnections<typeof redisConfig> {}
}
