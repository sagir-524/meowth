import type { ApplicationService } from '@adonisjs/core/types'

/**
 * Finishes started work before the app stops. It has to stay the last provider
 * in "adonisrc.ts": they shut down in reverse order, once all "terminating"
 * hooks are done. So by then the server has answered its last request and the
 * worker has ended its jobs, and mail, Redis and the database are still open.
 */
export default class StopProvider {
  constructor(protected app: ApplicationService) {}

  /** Hooks run newest first, so this one runs before the server's own, which closes it */
  async ready() {
    this.app.terminating(async () => {
      const { beginStop, hurryRequests } = await import('#services/stopping')
      beginStop()
      if (this.app.getEnvironment() === 'web') await hurryRequests()
    })
  }

  async shutdown() {
    // It never started, so there is no work, and the services may not even load
    if (!this.app.isReady) return

    const { finishWork } = await import('#services/stopping')
    const { leaveClosings } = await import('#services/stream_messages')
    await finishWork()
    await leaveClosings()
    // PM2 starts a process with a channel to itself, which would keep it alive
    // until "endAfter" ends it. What is still to be closed keeps it alive by itself.
    process.channel?.unref()
  }
}
