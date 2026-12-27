import env from '#start/env'
import { defineConfig, transports } from '@adonisjs/mail'

/** Mailpit from compose.yaml, which "start/env.ts" only allows outside production */
const MAILPIT = { host: '127.0.0.1', port: 1026 }

const port = env.get('SMTP_PORT', MAILPIT.port)
const username = env.get('SMTP_USERNAME')

/**
 * Mails carry links that prove who someone is. So in production they only travel
 * encrypted, unless SMTP_TLS says "none", for a mail server on the same machine.
 */
const tls =
  env.get('SMTP_TLS') ??
  (env.get('NODE_ENV') !== 'production' ? 'none' : port === 465 ? 'tls' : 'starttls')

const mailConfig = defineConfig({
  default: 'smtp',

  /**
   * The sender of every mail
   */
  from: {
    address: env.get('MAIL_FROM_ADDRESS', 'meowth@localhost.test'),
    name: env.get('MAIL_FROM_NAME', 'Meowth'),
  },

  mailers: {
    smtp: transports.smtp({
      host: env.get('SMTP_HOST', MAILPIT.host),
      port,
      secure: tls === 'tls',
      requireTLS: tls === 'starttls',
      ignoreTLS: tls === 'none',
      auth: username
        ? { type: 'login', user: username, pass: env.get('SMTP_PASSWORD')?.release() ?? '' }
        : undefined,

      /**
       * No request waits for a mail (app/services/mails.ts), but one to a dead
       * server should not stay in memory for minutes either.
       */
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    }),
  },
})

export default mailConfig

declare module '@adonisjs/mail/types' {
  export interface MailersList extends InferMailers<typeof mailConfig> {}
}
