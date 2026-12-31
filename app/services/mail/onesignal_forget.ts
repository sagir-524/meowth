/**
 * Asks OneSignal to forget an address that mails went to. It knows nothing of the app,
 * like "onesignal_transport.ts", and what it gives back is safe to log: never the
 * address, or OneSignal's text, which can have it.
 *
 * OneSignal keeps every address as a "subscription", and documents no way to delete one
 * by its address. What it documents is deleting a user by an id of ours, with all their
 * subscriptions. So this first makes a user with a random id and gives them the
 * address, which should move the subscription that is there, as an address is unique
 * within an app, and then deletes that user.
 *
 * NOT CERTAIN: the documentation of "Create user" says that subscriptions can be
 * transferred, but not that this request does it for an address that is there already.
 * Try it with the real key before launch (docs/HANDOFF.md). If it does not, only this
 * file has to change.
 */

import { retryAfter } from '#services/mail/onesignal_transport'

export const ONESIGNAL_API = 'https://api.onesignal.com'

/** For one request, to the end of its answer, in milliseconds */
export const FORGET_TIME = 5000

export type ForgetConfig = {
  appId: string
  apiKey: string
  /** Always ONESIGNAL_API, but in tests. Never from a setting: the key goes there */
  url: string
  time?: number
}

export type Forgotten =
  | { done: true }
  | {
      done: false
      /** Which of the two requests failed */
      step: 'claim' | 'delete'
      /** Null without an answer */
      status: number | null
      /** Milliseconds that OneSignal asked to wait */
      retryAfter: number
    }

/** Safe to repeat with the same id, whichever request it stopped at */
export async function forgetAddress(
  address: string,
  externalId: string,
  config: ForgetConfig
): Promise<Forgotten> {
  const users = `/apps/${encodeURIComponent(config.appId)}/users`

  const claim = await send(config, 'POST', users, {
    identity: { external_id: externalId },
    subscriptions: [{ type: 'Email', token: address }],
  })
  if (!claim.ok) return failed('claim', claim)

  // Accepted is enough: OneSignal deletes later. A user who is not there is gone already
  const deletion = await send(config, 'DELETE', `${users}/by/external_id/${externalId}`)
  if (!deletion.ok && deletion.status !== 404) return failed('delete', deletion)

  return { done: true }
}

type Answer = { ok: boolean; status: number | null; retryAfter: number }

const failed = (step: 'claim' | 'delete', { status, retryAfter: wait }: Answer): Forgotten => ({
  done: false,
  step,
  status,
  retryAfter: wait,
})

async function send(
  { apiKey, url, time = FORGET_TIME }: ForgetConfig,
  method: 'POST' | 'DELETE',
  path: string,
  body?: object
): Promise<Answer> {
  try {
    const response = await fetch(url + path, {
      method,
      headers: {
        Authorization: `Key ${apiKey}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
      // A redirect would take the key and the address somewhere else
      redirect: 'manual',
      signal: AbortSignal.timeout(time),
    })
    // Never read, as nothing in it is needed
    response.body?.cancel().catch(() => {})

    return {
      ok: response.ok,
      status: response.status,
      retryAfter: Math.max(0, retryAfter(response.headers.get('retry-after')) ?? 0),
    }
  } catch {
    // Not passed on: a header that cannot be sent is named in it, with the key
    return { ok: false, status: null, retryAfter: 0 }
  }
}
