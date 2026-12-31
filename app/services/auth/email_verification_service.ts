import type User from '#models/user'
import VerifyEmailMail from '#mails/verify_email_mail'
import { confirming } from '#services/auth/confirmed_address_service'
import { issueToken, useToken, VERIFY_EMAIL_HOURS } from '#services/auth/email_token_service'
import { sendMail } from '#services/mail/mail_service'
import { clientNetwork, countTowards } from '#services/auth/rate_limit_service'

/**
 * Proof that an email address belongs to the person who registered with it.
 * Until then they can do nothing else (see verified_email_middleware.ts).
 */

/** Enough for a mail that got lost, and too few to bother the owner of the address */
export const MAILS_PER_HOUR = 3
export const MAILS_PER_DAY = 10
/** For everyone at one address together */
export const MAILS_PER_IP = 20

/** Sends a new link, which ends the older one. Throws "E_TOO_MANY_REQUESTS" at a limit. */
export async function sendVerification(user: User, ip: string): Promise<void> {
  await countTowards([
    { key: `verify_mail_hour:${user.id}`, requests: MAILS_PER_HOUR, duration: '1 hour' },
    { key: `verify_mail_day:${user.id}`, requests: MAILS_PER_DAY, duration: '1 day' },
    { key: `verify_mail_ip:${clientNetwork(ip)}`, requests: MAILS_PER_IP, duration: '1 hour' },
  ])

  const { token, email } = await issueToken(user, 'verify_email', VERIFY_EMAIL_HOURS)
  sendMail(new VerifyEmailMail({ email, token, hours: VERIFY_EMAIL_HOURS }))
}

/**
 * Marks the address of this person as theirs, with the hash of a token that was
 * sent to it. False if it is not their token, or does not work any more.
 */
export async function verifyEmail(user: User, hash: string): Promise<boolean> {
  return confirming(async (client, confirm) => {
    const person = await useToken(user, hash, 'verify_email', client)
    if (!person) return false

    await confirm(person)
    return true
  })
}
