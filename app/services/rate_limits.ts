import limiter from '@adonisjs/limiter/services/main'
import { errors } from '@adonisjs/limiter'
import { errors as vineErrors } from '@vinejs/vine'
import { createHash } from 'node:crypto'
import { isIPv6 } from 'node:net'

/**
 * Something that may happen this often. The key says what, and by whom. An email
 * address is in it as "addressKey" only.
 */
export type RateLimit = { key: string; requests: number; duration: string }

/**
 * Counts something that is about to happen towards all of these limits. It is
 * counted before it happens, so parallel requests cannot get past them. Throws
 * "E_TOO_MANY_REQUESTS" once one is reached, and then counts towards none.
 */
export async function countTowards(limits: RateLimit[]): Promise<void> {
  const counted: RateLimit[] = []
  for (const limit of limits) {
    try {
      await limiter.use(limit).consume(limit.key)
      counted.push(limit)
    } catch (error) {
      for (const other of counted) await limiter.use(other).decrement(other.key)
      throw error
    }
  }
}

/** For the key of a limit, as Redis needs no list of addresses */
export const addressKey = (email: string) => createHash('sha256').update(email).digest('hex')

export const isTooMany = (
  error: unknown
): error is InstanceType<typeof errors.E_TOO_MANY_REQUESTS> =>
  error instanceof errors.E_TOO_MANY_REQUESTS

/** When to try again, such as "in 15 minutes" */
export function waitFor({
  response: { availableIn },
}: InstanceType<typeof errors.E_TOO_MANY_REQUESTS>) {
  const minutes = Math.max(1, Math.ceil(availableIn / 60))
  const [count, unit] = minutes <= 90 ? [minutes, 'minute'] : [Math.ceil(minutes / 60), 'hour']

  return `in ${count} ${unit}${count === 1 ? '' : 's'}`
}

/** An error about a whole form, which its page shows above the fields */
export function formError(message: string) {
  return new vineErrors.E_VALIDATION_ERROR([{ field: 'form', message, rule: 'form' }])
}

/**
 * Who a client address stands for. One connection has at least a whole IPv6
 * "/64" to choose addresses from, so all of those count as one.
 */
export function clientNetwork(ip: string): string {
  if (!isIPv6(ip)) return ip
  const ipv4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1]
  if (ipv4) return ipv4

  // Written in one way by the URL parser, but for "::", which stands for zeros
  const [start, end] = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1).split('::')
  const groups = start ? start.split(':') : []
  if (end !== undefined) {
    const after = end ? end.split(':') : []
    while (groups.length + after.length < 8) groups.push('0')
  }
  return `${groups.slice(0, 4).join(':')}::/64`
}
