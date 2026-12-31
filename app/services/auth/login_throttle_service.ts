import limiter from '@adonisjs/limiter/services/main'
import { errors as authErrors } from '@adonisjs/auth'
import { errors as limiterErrors } from '@adonisjs/limiter'
import { addressKey, clientNetwork } from '#services/auth/rate_limit_service'

export const FAILURES_PER_EMAIL_AND_IP = 5
export const FAILURES_PER_IP = 20
const WINDOW = '15 mins'

const accountKey = (email: string, ip: string) => `login:${clientNetwork(ip)}:${addressKey(email)}`

/**
 * Lets someone try again at once who has just set a new password through their
 * mail. Only for that address from where they are: the count of everything that
 * failed from there stays, or resetting one's own password would give fresh
 * guesses at the passwords of others.
 */
export async function forgetFailedLogins(email: string, ip: string): Promise<void> {
  await limiter
    .use({ requests: FAILURES_PER_EMAIL_AND_IP, duration: WINDOW })
    .delete(accountKey(email, ip))
}

/**
 * Runs a sign-in attempt, limiting the failed ones.
 *
 * The attempt is counted before the password is checked, so that parallel
 * guesses cannot get past the limit, and uncounted again if it succeeds.
 * Throws "E_TOO_MANY_REQUESTS" without running the attempt once a limit is
 * reached.
 */
export async function throttleLogin<T>(
  email: string,
  ip: string,
  attempt: () => Promise<T>
): Promise<T> {
  const perAccount = limiter.use({ requests: FAILURES_PER_EMAIL_AND_IP, duration: WINDOW })
  const perIp = limiter.use({ requests: FAILURES_PER_IP, duration: WINDOW })
  const key = accountKey(email, ip)
  const ipKey = `login_ip:${clientNetwork(ip)}`

  await perAccount.consume(key)
  try {
    await perIp.consume(ipKey)
  } catch (error) {
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) {
      await perAccount.decrement(key)
    }
    throw error
  }

  try {
    const result = await attempt()
    await perAccount.delete(key)
    await perIp.decrement(ipKey)
    return result
  } catch (error) {
    // Only wrong credentials count, not (say) a database outage
    if (!(error instanceof authErrors.E_INVALID_CREDENTIALS)) {
      await perAccount.decrement(key)
      await perIp.decrement(ipKey)
    }
    throw error
  }
}
