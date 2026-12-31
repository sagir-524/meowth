import logger from '@adonisjs/core/services/logger'
import { setTimeout } from 'node:timers/promises'
import { sweepPushes } from '#services/alerts/push_delivery_service'
import { sweepInvitations } from '#services/households/invitation_alert_service'
import { sweepRemovals } from '#services/mail/onesignal_removal_service'
import { sweepLimitChecks } from '#services/planning/limit_check_service'
import { runReminders } from '#services/planning/reminder_service'

/**
 * What the worker looks for every minute, without Redis: work that is due, or that was
 * left undone because a process stopped. A new one is only a new entry in "SWEEPS".
 */

const SWEEP_INTERVAL = 60_000

export type Sweep = {
  /** Stops early once the signal is aborted */
  run: (signal: AbortSignal) => Promise<unknown>
  /** For the log, when it throws */
  failure: string
}

/** In this order */
const SWEEPS: Sweep[] = [
  { run: sweepLimitChecks, failure: 'Could not look for unfinished limit checks' },
  {
    run: async (signal) => {
      if (!signal.aborted) await runReminders(new Date(), signal)
    },
    failure: "Could not make today's reminders. Trying again in a minute",
  },
  {
    run: sweepInvitations,
    failure: 'Could not look for invitations that nobody was told of',
  },
  { run: () => sweepPushes(), failure: 'Could not look for unsent pushes' },
  {
    run: sweepRemovals,
    failure: 'Could not look for addresses that OneSignal has to forget',
  },
]

/** One after the other. One that fails is logged, and the others still run. */
export async function sweepOnce(signal: AbortSignal, sweeps: Sweep[] = SWEEPS): Promise<void> {
  for (const { run, failure } of sweeps) {
    try {
      await run(signal)
    } catch (error) {
      logger.error({ err: error }, failure)
    }
  }
}

/** At once, for what happened while no worker ran, then every minute until the signal */
export async function keepSweeping(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    await sweepOnce(signal)
    await setTimeout(SWEEP_INTERVAL, undefined, { signal }).catch(() => {})
  }
}
