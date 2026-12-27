import User from '#models/user'
import ResetPasswordMail from '#mails/reset_password_mail'
import { createHash, randomInt } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { DateTime } from 'luxon'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import {
  endTokens,
  issueToken,
  ownerOfToken,
  RESET_PASSWORD_HOURS,
  useToken,
} from '#services/email_tokens'
import { mailsSettled, sendMail } from '#services/mails'
import { clientNetwork, countTowards } from '#services/rate_limits'
import { changePassword, endSessions } from '#services/user_accounts'
import { newPasswordValidator } from '#validators/user'

/**
 * A new password for someone who forgot theirs, by a link sent to their address.
 * Nothing here may tell whether an address has an account.
 */

/** Of one typed address, whether it has an account or not */
export const RESET_MAILS_PER_HOUR = 3
export const RESET_MAILS_PER_DAY = 10
/** For everyone at one address together */
export const RESET_MAILS_PER_IP = 20
export const RESETS_PER_IP = 20

/** The longest that making a link waits, in milliseconds */
const SPREAD = 2000

/** Links that are being made and sent */
const working = new Set<Promise<void>>()

/**
 * Sends a link to the account of this address, if there is one. The address must
 * be as the validator gives it. Throws "E_TOO_MANY_REQUESTS" at a limit.
 *
 * Only the limits are waited for. Everything that differs between an address with
 * an account and one without starts after "answered", so that neither the answer
 * nor the time it takes can tell them apart. It also starts a random moment
 * later: it slows whatever this server does meanwhile, which someone could time
 * with a second request.
 */
export async function requestPasswordReset(
  email: string,
  ip: string,
  answered: Promise<unknown>
): Promise<void> {
  // Redis needs no list of who was asked for
  const address = createHash('sha256').update(email).digest('hex')
  await countTowards([
    { key: `reset_mail_hour:${address}`, requests: RESET_MAILS_PER_HOUR, duration: '1 hour' },
    { key: `reset_mail_day:${address}`, requests: RESET_MAILS_PER_DAY, duration: '1 day' },
    { key: `reset_mail_ip:${clientNetwork(ip)}`, requests: RESET_MAILS_PER_IP, duration: '1 hour' },
  ])

  const work: Promise<void> = answered
    // Also when the browser went away without the answer
    .catch(() => {})
    // Not in tests, which wait for it
    .then(() => setTimeout(app.inTest ? 0 : randomInt(SPREAD)))
    .then(() => sendLink(email))
    .catch((error) => {
      // A failed query has the address in its message
      const { name, code } = error as Error & { code?: string }
      logger.error({ error: { name, code } }, 'Could not make a link to reset a password')
    })
    .finally(() => working.delete(work))
  working.add(work)
}

/** For tests, which must not end before the links are made and their mails sent */
export async function resetLinksSettled(): Promise<void> {
  await Promise.all(working)
  await mailsSettled()
}

/** Also for someone who never confirmed the address: the link does that too */
async function sendLink(email: string) {
  const user = await User.findBy('email', email)
  if (!user) return

  const { token, email: to } = await issueToken(user, 'reset_password', RESET_PASSWORD_HOURS)
  sendMail(new ResetPasswordMail({ email: to, token, hours: RESET_PASSWORD_HOURS }))
}

/** The address of the account that a link is for, if it still works */
export async function resetAddress(hash: string): Promise<string | null> {
  const id = await ownerOfToken(hash, 'reset_password')
  const user = id ? await User.find(id) : null

  return user?.email ?? null
}

/**
 * Sets a new password with the hash of a token that was sent by mail, which
 * proves that the address is theirs, and signs them out everywhere. Gives the
 * person, or null if the link does not work any more. Of two at once, one wins.
 * Throws "E_TOO_MANY_REQUESTS" at the limit.
 */
export async function resetPasswordWithLink(
  hash: string,
  data: { password: string; passwordConfirmation: string },
  ip: string
): Promise<User | null> {
  const { password } = await newPasswordValidator.validate(data)
  await countTowards([
    { key: `reset_ip:${clientNetwork(ip)}`, requests: RESETS_PER_IP, duration: '1 hour' },
  ])

  const id = await ownerOfToken(hash, 'reset_password')
  if (!id) return null

  const person = await db.transaction(async (client) => {
    const found = await useToken({ id }, hash, 'reset_password', client)
    if (!found) return null

    found.emailVerifiedAt ??= DateTime.now()
    await changePassword(found, password, client)
    // Also one that asks to confirm the address
    await endTokens(found, client)
    return found
  })
  if (person) await endSessions(person)

  return person
}
