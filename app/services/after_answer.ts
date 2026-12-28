import { randomInt } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'

/**
 * Work that a request must not wait for, because the time it takes would tell
 * something that the answer keeps to itself, such as who has an account.
 */

/** The longest that it waits, in milliseconds */
const SPREAD = 2000

/** Each with the words for its failure, which say what it is */
const working = new Map<Promise<void>, string>()

/**
 * Starts the work once the answer is out, and a random moment later: it slows
 * whatever this server does meanwhile, which someone could time with a second
 * request. A failure is logged with these words, and not retried.
 */
export function afterAnswer(
  answered: Promise<unknown>,
  run: () => Promise<unknown>,
  failure: string
): void {
  const later = answered
    // Also when the browser went away without the answer
    .catch(() => {})
    // Not in tests, which wait for it
    .then(() => setTimeout(app.inTest ? 0 : randomInt(SPREAD)))

  track(later.then(run), failure)
}

/** Starts at once what a request need not wait for, although it hides nothing */
export function withoutWaiting(run: () => Promise<unknown>, failure: string): void {
  track(run(), failure)
}

function track(running: Promise<unknown>, failure: string) {
  const work: Promise<void> = running
    .then(() => {})
    .catch((error) => {
      // A failed query has its values in its message, such as an address
      const { name, code } = error as Error & { code?: string }
      logger.error({ error: { name, code } }, failure)
    })
    .finally(() => working.delete(work))
  working.set(work, failure)
}

/** For a process that stops, and tests, which must not end before this work is done */
export async function laterWorkSettled(): Promise<void> {
  await Promise.all(working.keys())
}

/** What is not done yet, by the words for its failure */
export function unfinishedWork(): string[] {
  return [...working.values()]
}
