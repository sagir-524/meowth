/** Tables and columns whose values must not reach a log, not even a local one */
const SECRET = /"(password|remember_me_tokens|push_subscriptions)"/i

/** The values of a query, unless it may carry a password hash, a token or a push endpoint */
export function visibleBindings({ sql, bindings }: { sql: string; bindings?: unknown[] }) {
  return bindings?.length && SECRET.test(sql) ? '[hidden]' : bindings
}

/** A "process.hrtime" duration in milliseconds, to two decimals */
export function milliseconds([seconds, nanoseconds]: [number, number]) {
  return Math.round(seconds * 100_000 + nanoseconds / 10_000) / 100
}
