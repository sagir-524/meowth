import limiter from '@adonisjs/limiter/services/main'
import { errors as authErrors } from '@adonisjs/auth'
import { errors as limiterErrors } from '@adonisjs/limiter'

export const FAILURES_PER_EMAIL_AND_IP = 5
export const FAILURES_PER_IP = 20
const WINDOW = '15 mins'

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
  const accountKey = `login:${ip}:${email}`
  const ipKey = `login_ip:${ip}`

  await perAccount.consume(accountKey)
  try {
    await perIp.consume(ipKey)
  } catch (error) {
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) {
      await perAccount.decrement(accountKey)
    }
    throw error
  }

  try {
    const result = await attempt()
    await perAccount.delete(accountKey)
    await perIp.decrement(ipKey)
    return result
  } catch (error) {
    // Only wrong credentials count, not (say) a database outage
    if (!(error instanceof authErrors.E_INVALID_CREDENTIALS)) {
      await perAccount.decrement(accountKey)
      await perIp.decrement(ipKey)
    }
    throw error
  }
}
