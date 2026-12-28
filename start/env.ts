/*
|--------------------------------------------------------------------------
| Environment variables service
|--------------------------------------------------------------------------
|
| The `Env.create` method creates an instance of the Env service. The
| service validates the environment variables and also cast values
| to JavaScript data types.
|
*/

import { Env } from '@adonisjs/core/env'
import { proxyList, wholeNumberFrom } from '#services/env_rules'

/** Asked while validating, when NODE_ENV has been read from ".env" as well */
const notInProduction = () => process.env.NODE_ENV !== 'production'

export default await Env.create(new URL('../', import.meta.url), {
  // Node
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.string(),
  TZ: Env.schema.string.optional(),

  // App
  APP_KEY: Env.schema.secret(),
  APP_URL: Env.schema.string({ format: 'url', tld: false }),
  APP_NAME: Env.schema.string.optional(),
  // Proxies whose "X-Forwarded-For" is believed, "loopback" by default (config/app.ts)
  TRUST_PROXY: proxyList,

  // Session
  SESSION_DRIVER: Env.schema.enum(['redis', 'memory'] as const),

  // Database
  DB_HOST: Env.schema.string({ format: 'host' }),
  DB_PORT: Env.schema.number(),
  DB_USER: Env.schema.string(),
  DB_PASSWORD: Env.schema.secret(),
  DB_DATABASE: Env.schema.string(),
  // Most connections each process opens, 5 by default (config/database.ts)
  DB_POOL_MAX: wholeNumberFrom(1),

  // Redis
  REDIS_HOST: Env.schema.string({ format: 'host' }),
  REDIS_PORT: Env.schema.number(),
  REDIS_PASSWORD: Env.schema.secret.optional(),
  REDIS_KEY_PREFIX: Env.schema.string(),
  // The database number, 0 by default
  REDIS_DB: wholeNumberFrom(0),

  // Attached files. An absolute path, or one under the app root
  ATTACHMENTS_PATH: Env.schema.string.optional(),

  // Web push. Without all three it is off (app/services/push_keys.ts)
  VAPID_PUBLIC_KEY: Env.schema.string.optional(),
  VAPID_PRIVATE_KEY: Env.schema.secret.optional(),
  VAPID_SUBJECT: Env.schema.string.optional(),

  // Mail. Outside production the defaults in config/mail.ts are those of Mailpit
  SMTP_HOST: Env.schema.string.optionalWhen(notInProduction, { format: 'host' }),
  SMTP_PORT: Env.schema.number.optionalWhen(notInProduction),
  SMTP_USERNAME: Env.schema.string.optional(),
  SMTP_PASSWORD: Env.schema.secret.optional(),
  SMTP_TLS: Env.schema.enum.optional(['tls', 'starttls', 'none'] as const),
  MAIL_FROM_ADDRESS: Env.schema.string.optionalWhen(notInProduction, { format: 'email' }),
  MAIL_FROM_NAME: Env.schema.string.optional(),

  // Rate limiting
  LIMITER_STORE: Env.schema.enum(['redis', 'memory'] as const),
})
