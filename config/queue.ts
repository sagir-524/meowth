import app from '@adonisjs/core/services/app'
import { defineConfig, drivers, exponentialBackoff } from '@adonisjs/queue'

/**
 * Jobs go through the default Redis connection, and so under its key prefix.
 * They run in the worker (commands/worker.ts), never in the web server.
 */
const queueConfig = defineConfig({
  default: 'redis',

  adapters: {
    redis: drivers.redis({ connectionName: 'main' }),
  },

  defaultJobOptions: {
    // After about 1, 2 and 4 seconds
    maxRetries: 3,
    retry: { backoff: exponentialBackoff() },
    // Nothing is kept in Redis once a job has ended
    removeOnComplete: true,
    removeOnFail: true,
  },

  worker: {
    concurrency: 5,
  },

  locations: [app.makePath('app/jobs/**/*.{ts,js}')],
})

export default queueConfig
