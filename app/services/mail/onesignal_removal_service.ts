import User from '#models/user'
import OneSignalRemoval from '#models/onesignal_removal'
import env from '#start/env'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import encryption from '@adonisjs/core/services/encryption'
import logger from '@adonisjs/core/services/logger'
import { withoutWaiting } from '#services/system/after_answer_service'
import { forgetAddress, ONESIGNAL_API, type ForgetConfig } from '#services/mail/onesignal_forget'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * The addresses of deleted logins that OneSignal still has to forget.
 *
 * A row is saved in the transaction that deletes the login, and deleted once OneSignal
 * has accepted. So whatever happens in between is made up for by the worker's sweep,
 * for as long as it takes. It has the address, encrypted, as nothing else does by then.
 */

/** Minutes to wait after each failed attempt. The last one again and again. */
const RETRY_AFTER = [1, 5, 15, 60, 6 * 60, 24 * 60]

/** How long a row belongs to whoever tries it: longer than both requests may take */
const CLAIM_SECONDS = 60

const WEEK = 7 * 24 * 60 * 60_000

const PURPOSE = 'onesignal_removal'

/** From the settings. Only tests change it. */
export const removalSettings: { inUse: boolean; config: ForgetConfig } = {
  /** Whether mails go through OneSignal, so that it has the address */
  inUse: env.get('MAIL_DRIVER') === 'onesignal',
  config: {
    appId: env.get('ONESIGNAL_APP_ID') ?? '',
    apiKey: env.get('ONESIGNAL_API_KEY')?.release() ?? '',
    url: ONESIGNAL_API,
  },
}

/** Call it in the transaction that deletes the login, and "startRemovals" after the commit */
export async function queueRemoval(
  address: string,
  client: TransactionClientContract
): Promise<void> {
  if (!removalSettings.inUse) return

  await OneSignalRemoval.create(
    {
      externalId: randomUUID(),
      address: encryption.encrypt(address, { purpose: PURPOSE }),
      attempts: 0,
      nextAttemptAt: DateTime.now(),
    },
    { client }
  )
}

/** Tries at once what is due, without being waited for */
export function startRemovals(): void {
  if (!removalSettings.inUse) return
  withoutWaiting(() => sweepRemovals(), 'Could not ask OneSignal to forget an address')
}

/**
 * Tries everything that is due, one after another. Safe to run twice at once. Stops
 * early once the signal is aborted.
 */
export async function sweepRemovals(signal?: AbortSignal): Promise<void> {
  if (!removalSettings.inUse) return

  while (!signal?.aborted) {
    const removal = await claimDue()
    if (!removal) return
    await attempt(removal)
  }
}

/**
 * Takes one that is due, so that no other process tries it too. If this one dies, it
 * is due again when the claim runs out.
 */
async function claimDue(): Promise<OneSignalRemoval | null> {
  return db.transaction(async (client) => {
    const removal = await OneSignalRemoval.query({ client })
      .where('nextAttemptAt', '<=', DateTime.now().toJSDate())
      .orderBy('nextAttemptAt')
      .forUpdate()
      .skipLocked()
      .first()
    if (!removal) return null

    const nextAttemptAt = DateTime.now().plus({ seconds: CLAIM_SECONDS })
    return removal.merge({ attempts: removal.attempts + 1, nextAttemptAt }).save()
  })
}

async function attempt(removal: OneSignalRemoval): Promise<void> {
  const { id, attempts, externalId } = removal
  const address = encryption.decrypt<string>(removal.address, PURPOSE)
  if (address === null) {
    logger.error(
      { removalId: id },
      'Cannot read an address that OneSignal has to forget. Was APP_KEY changed?'
    )
    return later(removal, 0)
  }

  // Somebody has registered with it again. Forgetting it now could lose their mails, and
  // OneSignal has it for them. If they delete their login as well, that asks again. An
  // address that is not confirmed may be typed by a stranger, so that one only waits
  const person = await User.findBy('email', address)
  if (person) return person.emailVerifiedAt ? removal.delete() : later(removal, 0)

  const outcome = await forgetAddress(address, externalId, removalSettings.config)
  if (outcome.done) return removal.delete()

  const { step, status, retryAfter } = outcome
  logger.warn(
    { removalId: id, attempts, step, status },
    'OneSignal has not forgotten an address yet. Trying again later'
  )
  await later(removal, retryAfter)
}

/** Never earlier than OneSignal asked for, unless that is more than a week */
async function later(removal: OneSignalRemoval, wait: number) {
  const minutes = RETRY_AFTER[Math.min(removal.attempts, RETRY_AFTER.length) - 1]
  const milliseconds = Math.max(minutes * 60_000, Math.min(wait, WEEK))
  await removal.merge({ nextAttemptAt: DateTime.now().plus({ milliseconds }) }).save()
}
