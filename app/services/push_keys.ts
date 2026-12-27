import env from '#start/env'
import { createECDH } from 'node:crypto'
import logger from '@adonisjs/core/services/logger'

/**
 * The key pair (VAPID) that identifies this server to push services. A browser
 * is tied to the public key it subscribed with, so a new pair cuts off every
 * device until its next visit. "node ace push:keys" makes one.
 */
export type PushKeys = { publicKey: string; privateKey: string; subject: string }

let checked: { source: string; keys: PushKeys | null } | undefined

/** Null when push is not set up, or not correctly. The rest of the app runs without. */
export function pushKeys(): PushKeys | null {
  const keys = {
    publicKey: env.get('VAPID_PUBLIC_KEY') ?? '',
    privateKey: env.get('VAPID_PRIVATE_KEY')?.release() ?? '',
    subject: env.get('VAPID_SUBJECT') ?? '',
  }

  // Checked, and complained about, only once
  const source = JSON.stringify(keys)
  if (checked?.source !== source) {
    const problem = problemWith(keys)
    const unset = !keys.publicKey && !keys.privateKey
    if (problem && !unset) logger.error(`Web push is off: ${problem}`)
    checked = { source, keys: problem ? null : keys }
  }

  return checked.keys
}

function problemWith({ publicKey, privateKey, subject }: PushKeys): string | null {
  if (!publicKey || !privateKey) return 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are both needed'
  if (!/^(mailto:.+@.+|https:\/\/.+)$/.test(subject)) {
    return 'VAPID_SUBJECT must be a mailto: or https: address'
  }

  try {
    const pair = createECDH('prime256v1')
    pair.setPrivateKey(privateKey, 'base64url')
    if (pair.getPublicKey('base64url') === publicKey) return null
  } catch {
    // Not a key at all
  }

  return 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not a pair'
}
