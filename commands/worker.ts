import { setTimeout } from 'node:timers/promises'
import QueueWork from '@adonisjs/queue/commands/queue_work'

const SWEEP_INTERVAL = 60_000

/**
 * The package's own worker, "queue:work", plus a sweep that needs no Redis. So
 * run this one: "queue:work" is left out of adonisrc.ts on purpose.
 */
export default class Worker extends QueueWork {
  static commandName = 'worker'
  static description = 'Run background jobs, such as limit alerts'

  async run() {
    const stop = new AbortController()
    const sweeping = this.#sweep(stop.signal)
    // Before the database connections close
    this.app.terminating(() => {
      stop.abort()
      return sweeping
    })

    await super.run()
  }

  /** At once, for what happened while no worker ran, then every minute */
  async #sweep(signal: AbortSignal) {
    // Imported here because models and services need the booted app
    const { sweepLimitChecks } = await import('#services/limit_checks')
    const logger = await this.app.container.make('logger')

    while (!signal.aborted) {
      try {
        await sweepLimitChecks(signal)
      } catch (error) {
        logger.error({ err: error }, 'Could not look for unfinished limit checks')
      }
      await setTimeout(SWEEP_INTERVAL, undefined, { signal }).catch(() => {})
    }
  }
}
