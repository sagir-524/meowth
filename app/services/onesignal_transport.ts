/**
 * A transport for "@adonisjs/mail" that sends through OneSignal's email API. It
 * knows nothing of the app, and "config/mail.ts" imports it before the app boots.
 *
 * What it throws is safe to log: OneSignal's answers can have the address in
 * them, so no error carries their text, or the error that caused it.
 */

import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { MailResponse, type Message } from '@adonisjs/mail'
import type { MailTransportContract, NodeMailerMessage, Recipient } from '@adonisjs/mail/types'

export const ONESIGNAL_URL = 'https://api.onesignal.com/notifications?c=email'

const MAX_TRIES = 3

/** In milliseconds */
export const ONESIGNAL_TIMES = {
  /** All tries of one mail and the pauses between them */
  total: 14_000,
  /** One try, to the end of its answer. Short enough that all three fit */
  perTry: 4000,
  /** Before the second try. Doubled before the third */
  pause: 500,
}

type OneSignalMessage = NodeMailerMessage & { includeUnsubscribed?: boolean }

/**
 * Sends this mail also to someone who unsubscribed. Only for mails about the
 * person's own account, which they cannot get by another way. A mail that does
 * not ask for this stays away from those who unsubscribed.
 */
export function includeUnsubscribed(message: Message) {
  const flagged: OneSignalMessage = message.nodeMailerMessage
  flagged.includeUnsubscribed = true
}

export class OneSignalError extends Error {
  name = 'OneSignalError'

  constructor(
    message: string,
    readonly code: string,
    readonly responseCode?: number
  ) {
    super(message)
  }
}

interface OneSignalConfig {
  appId: string
  apiKey: string
  /** Always ONESIGNAL_URL, but in tests. Never from a setting: the key goes there */
  url: string
  times?: typeof ONESIGNAL_TIMES
}

type Outcome = { id: string } | { error: OneSignalError; retry: boolean; retryAfter?: number }

const address = (recipient: Recipient) =>
  typeof recipient === 'string' ? recipient : recipient.address

export class OneSignalTransport implements MailTransportContract {
  #config: OneSignalConfig

  constructor(config: OneSignalConfig) {
    this.#config = config
  }

  async send(message: OneSignalMessage) {
    const { from, to, payload } = this.#payload(message)
    const body = JSON.stringify(payload)
    const { total, perTry, pause } = this.#config.times ?? ONESIGNAL_TIMES
    const deadline = performance.now() + total

    for (let tries = 1; ; tries++) {
      const left = deadline - performance.now()
      const outcome = await this.#post(body, Math.max(0, Math.floor(Math.min(perTry, left))))
      if ('id' in outcome) return new MailResponse(outcome.id, { from, to }, {})

      const wait = Math.max(pause * 2 ** (tries - 1), outcome.retryAfter ?? 0)
      // Never earlier than OneSignal asked, so a wait that does not fit ends it
      if (!outcome.retry || tries === MAX_TRIES || performance.now() + wait >= deadline) {
        throw outcome.error
      }
      await sleep(wait)
    }
  }

  /** The same for every try, with one "idempotency_key", so that it is sent once */
  #payload(message: OneSignalMessage) {
    const { from, to, subject, html, replyTo, cc, bcc, attachments } = message
    // Rather no mail than one that lost a part or a recipient without a word
    if (!from || !to?.length || !html || cc?.length || bcc?.length || attachments?.length) {
      throw new OneSignalError(
        'Only HTML mails to "to" addresses, without attachments, can be sent',
        'E_ONESIGNAL_UNSUPPORTED'
      )
    }

    const sender = address(from)
    const recipients = to.map(address)

    return {
      from: sender,
      to: recipients,
      payload: {
        app_id: this.#config.appId,
        email_to: recipients,
        email_subject: subject,
        email_body: withoutTemplates(String(html)),
        email_from_name: typeof from === 'string' ? undefined : from.name,
        email_from_address: sender,
        email_reply_to_address: replyTo?.length ? address(replyTo[0]) : undefined,
        // Tracked links go through another address, with the token in them
        disable_email_click_tracking: true,
        include_unsubscribed: message.includeUnsubscribed === true,
        idempotency_key: randomUUID(),
      },
    }
  }

  async #post(body: string, timeLimit: number): Promise<Outcome> {
    let response: Response
    let text = ''
    try {
      response = await fetch(this.#config.url, {
        method: 'POST',
        headers: {
          'Authorization': `Key ${this.#config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
        // A redirect would take the key and the mail somewhere else
        redirect: 'manual',
        // Also ends the reading of the answer
        signal: AbortSignal.timeout(timeLimit),
      })
      if (response.ok) text = await response.text()
      else response.body?.cancel().catch(() => {})
    } catch {
      return {
        retry: true,
        error: new OneSignalError('No answer from OneSignal', 'E_ONESIGNAL_NO_ANSWER'),
      }
    }

    const { status } = response
    if (!response.ok) {
      return {
        retry: status === 429 || status === 503,
        retryAfter: retryAfter(response.headers.get('retry-after')),
        error: new OneSignalError('OneSignal refused the mail', 'E_ONESIGNAL_REFUSED', status),
      }
    }

    const id = sentId(text)
    if (id) return { id }

    return {
      retry: false,
      error: new OneSignalError('OneSignal did not send the mail', 'E_ONESIGNAL_NOT_SENT', status),
    }
  }
}

/**
 * OneSignal can read "{{ }}" and "{% %}" as Liquid, and an address in the mail may
 * have them. As an HTML entity a brace looks the same to the reader. A lone one
 * stays as it is, as styles need it.
 */
function withoutTemplates(html: string) {
  return html.replace(/\{(?=[{%])/g, '&#123;')
}

/** A "Retry-After" header, as seconds or a date, in milliseconds */
export function retryAfter(header: string | null) {
  if (!header) return undefined
  const wait = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()

  return Number.isNaN(wait) ? undefined : wait
}

/**
 * The id of a sent mail. A success can also mean that nothing was sent: the id is
 * then empty, or the addresses are listed as invalid.
 */
function sentId(text: string): string | null {
  try {
    const answer = JSON.parse(text)
    if (answer?.errors?.invalid_email_tokens?.length) return null

    return typeof answer?.id === 'string' && answer.id ? answer.id : null
  } catch {
    return null
  }
}
