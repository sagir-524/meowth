import logger from '@adonisjs/core/services/logger'

/** PostgreSQL stopped this one of two that waited for each other */
const DEADLOCK = '40P01'
const ATTEMPTS = 3

/**
 * Runs a whole transaction again if it met a deadlock. For those that lock much at once:
 * deleting a household or a login, leaving and removing. They lock in the order of a
 * write. But some single statements lock many rows of a table in no order, such as
 * marking all notifications as read or removing old limit checks, and an entry saved
 * during those locks can be changed at once.
 */
export async function retryDeadlocks<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if ((error as { code?: string }).code !== DEADLOCK || attempt === ATTEMPTS) throw error
      logger.warn({ attempt }, 'A change met a deadlock. Trying again')
    }
  }
}
