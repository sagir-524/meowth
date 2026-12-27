/** Tables and columns whose values must not reach a log, not even a local one */
const SECRET = /"(password|remember_me_tokens|push_subscriptions|email_tokens|invitations)"/i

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
