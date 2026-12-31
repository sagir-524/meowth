import { setTimeout } from 'node:timers/promises'
import QueueWork from '@adonisjs/queue/commands/queue_work'

const SWEEP_INTERVAL = 60_000

/**
 * The package's own worker, "queue:work", plus a sweep that needs no Redis. So
 * run this one: "queue:work" is left out of adonisrc.ts on purpose.
 */
export default class Worker extends QueueWork {
  static commandName = 'worker'
  static description = 'Run background jobs, such as limit alerts and reminders'

  async run() {
    await import('#start/logging')
    const { beginStop, doneInTime } = await import('#services/system/stopping_service')
    // The time limit counts from the signal, not from the end of the running jobs
    process.once('SIGTERM', beginStop)
    process.once('SIGINT', beginStop)

    const stop = new AbortController()
    const sweeping = this.#sweep(stop.signal)
    // Before the database connections close
    this.app.terminating(async () => {
      // It may still send mails and pushes, which "stop_provider.ts" waits for
      stop.abort()
      await doneInTime(sweeping)
    })

    await super.run()
  }

  /** At once, for what happened while no worker ran, then every minute */
  async #sweep(signal: AbortSignal) {
    // Imported here because models and services need the booted app
    const { sweepLimitChecks } = await import('#services/planning/limit_check_service')
    const { runReminders } = await import('#services/planning/reminder_service')
    const { sweepInvitations } = await import('#services/households/invitation_alert_service')
    const { sweepPushes } = await import('#services/alerts/push_delivery_service')
    const { sweepRemovals } = await import('#services/mail/onesignal_removal_service')
    const { pushKeys } = await import('#services/alerts/push_keys')
    const logger = await this.app.container.make('logger')

    if (!pushKeys()) logger.info('Web push is not set up, so alerts only appear in the app')

    while (!signal.aborted) {
      try {
        await sweepLimitChecks(signal)
      } catch (error) {
        logger.error({ err: error }, 'Could not look for unfinished limit checks')
      }
      try {
        if (!signal.aborted) await runReminders(new Date(), signal)
      } catch (error) {
        logger.error({ err: error }, "Could not make today's reminders. Trying again in a minute")
      }
      try {
        await sweepInvitations(signal)
      } catch (error) {
        logger.error({ err: error }, 'Could not look for invitations that nobody was told of')
      }
      try {
        await sweepPushes()
      } catch (error) {
        logger.error({ err: error }, 'Could not look for unsent pushes')
      }
      try {
        await sweepRemovals(signal)
      } catch (error) {
        logger.error({ err: error }, 'Could not look for addresses that OneSignal has to forget')
      }
      await setTimeout(SWEEP_INTERVAL, undefined, { signal }).catch(() => {})
    }
  }
}
