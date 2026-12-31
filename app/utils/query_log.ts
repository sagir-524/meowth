import { stdSerializers } from '@adonisjs/core/logger'

/** Tables and columns whose values must not reach a log, not even a local one */
const SECRET =
  /"(password|remember_me_tokens|push_subscriptions|email_tokens|invitations|onesignal_removals|email|person_email)"/i

/** The values of a query, unless it may carry a password hash, a token or a push endpoint */
export function visibleBindings({ sql, bindings }: { sql: string; bindings?: unknown[] }) {
  return bindings?.length && SECRET.test(sql) ? '[hidden]' : bindings
}

/** The URL of a request without the token of a link from a mail */
export function visibleUrl(url: string) {
  const [path, ...query] = url.split('?')
  if (!query.length) return url

  const parts = query.join('?').split('&')
  return `${path}?${parts.map((part) => (isToken(part) ? 'token=[hidden]' : part)).join('&')}`
}

/** Read as a server would, which also takes "%74oken" for "token" */
const isToken = (part: string) =>
  [...new URLSearchParams(part).keys()].some((name) => /^token\b/i.test(name))

/** A "process.hrtime" duration in milliseconds, to two decimals */
export function milliseconds([seconds, nanoseconds]: [number, number]) {
  return Math.round(seconds * 100_000 + nanoseconds / 10_000) / 100
}

type Cause = { message?: string; severity?: string; code?: string; cause?: unknown }

/** What PostgreSQL adds that can hold a value, up to the whole row that it refused */
const WITH_VALUES = ['detail', 'where', 'internalQuery', 'hint']

/**
 * An error for the log, as pino shows it but without the values that PostgreSQL
 * repeats. Which table, column and constraint it was about stays.
 */
export function visibleError(error: unknown) {
  const shown = stdSerializers.err(error as Error) as unknown
  if (!(error instanceof Error) || !shown || typeof shown !== 'object') return shown

  const found = shown as Record<string, unknown>
  let cause: Cause | undefined = error
  // The message and stack also have those of what caused it
  for (let depth = 0; cause && depth < 5; depth++) {
    const { message, severity, code } = cause
    if (severity && code) {
      if (depth === 0) for (const name of WITH_VALUES) delete found[name]
      // Data that a column cannot hold is quoted near the end of the message
      const safe = code.startsWith('22')
        ? message?.replace(/(: |value )".*$/s, '$1[hidden]')
        : message
      for (const name of ['message', 'stack']) {
        const text = found[name]
        if (message && safe !== undefined && typeof text === 'string') {
          found[name] = text.replaceAll(message, () => safe)
        }
      }
    }
    cause = cause.cause as Cause | undefined
  }

  return found
}
