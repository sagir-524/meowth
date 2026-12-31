import QueueWork from '@adonisjs/queue/commands/queue_work'

/**
 * The package's own worker, "queue:work", plus a sweep that needs no Redis
 * (app/services/workflows/sweep_service.ts). So run this one: "queue:work" is left out of
 * adonisrc.ts on purpose.
 */
export default class Worker extends QueueWork {
  static commandName = 'worker'
  static description = 'Run background jobs, such as limit alerts and reminders'

  async run() {
    await import('#start/logging')
    const { beginStop, doneInTime } = await import('#services/workflows/stopping_service')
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

  async #sweep(signal: AbortSignal) {
    // Imported here because models and services need the booted app
    const { keepSweeping } = await import('#services/workflows/sweep_service')
    const { pushKeys } = await import('#services/alerts/push_keys')
    const logger = await this.app.container.make('logger')

    if (!pushKeys()) logger.info('Web push is not set up, so alerts only appear in the app')
    await keepSweeping(signal)
  }
}
