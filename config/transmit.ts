import env from '#start/env'
import { defineConfig } from '@adonisjs/transmit'
import { redis } from '@adonisjs/transmit/transports/redis'

/**
 * Live messages to open screens. The worker publishes them through Redis and
 * the web server, which holds the streams, passes them on.
 */
export default defineConfig({
  // Keeps idle connections open through proxies, and lets a screen notice a dead one
  pingInterval: '25s',

  transport: {
    driver: redis({
      host: env.get('REDIS_HOST'),
      port: env.get('REDIS_PORT'),
      password: env.get('REDIS_PASSWORD')?.release(),
      // Channels are shared by all databases, so the prefix below still counts
      db: env.get('REDIS_DB') ?? 0,
      retryStrategy: (times) => Math.min(times * 50, 2000),
      // Wait for Redis instead of failing: a failed first subscription would
      // be an unhandled error that stops the process
      maxRetriesPerRequest: null,
    }),
    // ioredis does not put its key prefix on channel names, so it is here.
    // Without it, development and the test suites would hear each other.
    channel: `${env.get('REDIS_KEY_PREFIX')}transmit::broadcast`,
  },
})
