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
import { proxyList, serverAddress, wholeNumberFrom } from '#utils/env_rules'
import { parseFileSize } from '#utils/file_size'

/** Asked while validating, when NODE_ENV has been read from ".env" as well */
const notInProduction = () => process.env.NODE_ENV !== 'production'
const mailsThroughOneSignal = () => process.env.MAIL_DRIVER === 'onesignal'
const notThroughOneSignal = () => !mailsThroughOneSignal()
const filesInS3 = () => process.env.DRIVE_DISK === 's3'
const filesNotInS3 = () => !filesInS3()
const noSmtpNeeded = () => notInProduction() || mailsThroughOneSignal()

/**
 * A size with its unit, kept as text: what a rule returns is written back to
 * "process.env", and a process that this one starts would refuse bytes
 */
function optionalFileSize(key: string, value?: string) {
  if (!value) return undefined

  if (parseFileSize(value) === null) {
    throw new Error(`"${key}" must be a size such as "500mb" or "20gb"`)
  }
  return value
}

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

  // Attached files: in a folder unless DRIVE_DISK says "s3" (config/drive.ts)
  DRIVE_DISK: Env.schema.enum.optional(['fs', 's3'] as const),
  // The folder. An absolute path, or one under the app root
  ATTACHMENTS_PATH: Env.schema.string.optional(),
  // HTTP is fine for a store on the same machine or Docker network
  S3_ENDPOINT: serverAddress(filesInS3),
  S3_REGION: Env.schema.string.optionalWhen(filesNotInS3),
  S3_BUCKET: Env.schema.string.optionalWhen(filesNotInS3),
  S3_ACCESS_KEY: Env.schema.secret.optionalWhen(filesNotInS3),
  S3_SECRET_KEY: Env.schema.secret.optionalWhen(filesNotInS3),
  // All of them together, such as "20gb", which is the default (app/services/attachments/attachment_service.ts)
  ATTACHMENTS_TOTAL_LIMIT: optionalFileSize,

  // Web push. Without all three it is off (app/services/alerts/push_keys.ts)
  VAPID_PUBLIC_KEY: Env.schema.string.optional(),
  VAPID_PRIVATE_KEY: Env.schema.secret.optional(),
  VAPID_SUBJECT: Env.schema.string.optional(),

  // Mail, by SMTP unless MAIL_DRIVER says "onesignal". Outside production the
  // SMTP defaults in config/mail.ts are those of Mailpit
  MAIL_DRIVER: Env.schema.enum.optional(['smtp', 'onesignal'] as const),
  ONESIGNAL_APP_ID: Env.schema.string.optionalWhen(notThroughOneSignal, {
    format: 'uuid',
    message: 'ONESIGNAL_APP_ID must be the app id, a UUID, with MAIL_DRIVER=onesignal',
  }),
  ONESIGNAL_API_KEY: Env.schema.secret.optionalWhen(notThroughOneSignal, {
    message: 'ONESIGNAL_API_KEY is missing, and MAIL_DRIVER=onesignal needs it',
  }),
  SMTP_HOST: Env.schema.string.optionalWhen(noSmtpNeeded, { format: 'host' }),
  SMTP_PORT: Env.schema.number.optionalWhen(noSmtpNeeded),
  SMTP_USERNAME: Env.schema.string.optional(),
  SMTP_PASSWORD: Env.schema.secret.optional(),
  SMTP_TLS: Env.schema.enum.optional(['tls', 'starttls', 'none'] as const),
  MAIL_FROM_ADDRESS: Env.schema.string.optionalWhen(notInProduction, { format: 'email' }),
  MAIL_FROM_NAME: Env.schema.string.optional(),

  // Rate limiting
  LIMITER_STORE: Env.schema.enum(['redis', 'memory'] as const),
})
