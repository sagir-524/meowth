import env from '#start/env'
import app from '@adonisjs/core/services/app'
import { HttpContext } from '@adonisjs/core/http'
import { defineConfig, targets } from '@adonisjs/core/logger'
import { visibleError } from '#services/query_log'

const loggerConfig = defineConfig({
  /**
   * Default logger name used by ctx.logger and app logger calls.
   */
  default: 'app',

  loggers: {
    app: {
      /**
       * Toggle this logger on/off.
       */
      enabled: true,

      /**
       * Logger name shown in log records.
       */
      name: env.get('APP_NAME'),

      /**
       * Minimum level to output (trace, debug, info, warn, error, fatal).
       */
      level: env.get('LOG_LEVEL'),

      /**
       * Services log through the shared logger, which does not know the
       * request. "ctx.logger" already has the id, so it is not added twice.
       */
      mixin: (_, __, logger) => {
        const requestId = HttpContext.get()?.request.id()
        return requestId && !logger.bindings().request_id ? { request_id: requestId } : {}
      },

      /** PostgreSQL repeats values, such as an address, in what it says of an error */
      serializers: { err: visibleError },

      /**
       * Configure where logs are written.
       * Pretty logs in development, one line each (an error keeps its stack), JSON in production.
       */
      transport: {
        targets: targets()
          .pushIf(!app.inProduction, targets.pretty({ singleLine: true }))
          .pushIf(app.inProduction, targets.file({ destination: 1 }))
          .toArray(),
      },
    },
  },
})

export default loggerConfig

/**
 * Inferring types for the list of loggers you have configured
 * in your application.
 */
declare module '@adonisjs/core/types' {
  export interface LoggersList extends InferLoggers<typeof loggerConfig> {}
}
