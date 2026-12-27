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

    const stop = new AbortController()
    const sweeping = this.#sweep(stop.signal)
    // Before the database connections close
    this.app.terminating(async () => {
      const { pushesSettled } = await import('#services/push_delivery')
      stop.abort()
      await sweeping
      await pushesSettled()
    })

    await super.run()
  }

  /** At once, for what happened while no worker ran, then every minute */
  async #sweep(signal: AbortSignal) {
    // Imported here because models and services need the booted app
    const { sweepLimitChecks } = await import('#services/limit_checks')
    const { runReminders } = await import('#services/reminders')
    const { sweepInvitations } = await import('#services/invitation_alerts')
    const { sweepPushes } = await import('#services/push_delivery')
    const { pushKeys } = await import('#services/push_keys')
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
      await setTimeout(SWEEP_INTERVAL, undefined, { signal }).catch(() => {})
    }
  }
}
