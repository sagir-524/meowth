import env from '#start/env'
import mail from '@adonisjs/mail/services/main'
import logger from '@adonisjs/core/services/logger'
import type { BaseMail } from '@adonisjs/mail'

/** Mails on their way, with their kinds */
const sending = new Map<Promise<void>, string>()

/**
 * Sends a mail without being waited for: a mail server that is slow or down must
 * not hold up a request, or undo what it saved. It never throws and does
 * not try again itself, so the screen has to offer sending it again.
 */
export function sendMail(message: BaseMail): void {
  const work: Promise<void> = deliver(message).finally(() => sending.delete(work))
  sending.set(work, message.constructor.name)
}

/** For a process that stops, and tests, which must not end before their mails are sent */
export async function mailsSettled(): Promise<void> {
  await Promise.all(sending.keys())
}

/** The kinds of those on their way, without any address */
export function unsentMails(): string[] {
  return [...sending.values()]
}

async function deliver(message: BaseMail) {
  try {
    await mail.send(message)
  } catch (error) {
    // The error itself can have the address in it, and what the server said about it
    const { name, code, command, responseCode } = error as Error & Record<string, unknown>
    logger.error(
      {
        mail: message.constructor.name,
        error: { name, code, command, response_code: responseCode },
      },
      'Could not send a mail'
    )
  }
}

/** A full address for a mail. Never from the request, whose Host header anyone can write. */
export function appUrl(path: string): string {
  return new URL(path, env.get('APP_URL')).href
}
