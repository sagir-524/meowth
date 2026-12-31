import app from '@adonisjs/core/services/app'

/**
 * What a process still does when it is told to stop: answer the requests it has,
 * and finish the mails and later work they left. All of it has one time limit,
 * because Docker kills a process that takes too long.
 */

/** In milliseconds. "stop_grace_period" in deploy/compose.yaml has to be longer than both together. */
export const STOP = {
  /** For requests, later work, mails and pushes, counted from the start of the stop */
  work: 15_000,
  /** Then for closing the connections, after which the process ends whatever is open */
  closing: 3000,
}

let deadline: number | undefined

/** Starts the time limit. Only the first call counts. */
export function beginStop(): void {
  if (deadline !== undefined) return
  deadline = performance.now() + STOP.work
  // Also for what does not look at the time limit, such as a job that is running
  endAfter(STOP.work + STOP.closing)
}

/**
 * Ends the process by then, if something still keeps it alive: a mail server
 * that never answers, or a connection that Redis does not close.
 */
function endAfter(time: number): void {
  // Not in the test runner, where it would hide what was left open
  if (app.getEnvironment() === 'test') return

  setTimeout(async () => {
    const logger = await app.container.make('logger')
    logger.warn('Stopped without waiting for what is still open')
    process.exit()
  }, time).unref()
}

function timeLeft(): number {
  beginStop()
  return Math.max(0, deadline! - performance.now())
}

/** Waits for the work until the time limit, and says whether it was done by then */
export async function doneInTime(work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, timeLeft(), false)
  })

  return Promise.race([work.then(() => true), late]).finally(() => clearTimeout(timer))
}

/**
 * Keeps connections from holding up the server, which stops only when all are
 * closed. Call it before the server closes.
 */
export async function hurryRequests(): Promise<void> {
  const server = await app.container.make('server')
  const http = server.getNodeServer()
  if (!http) return

  // Node closes those that are idle now, but not one that a proxy or browser keeps
  // open after its last answer
  const idle = setInterval(() => http.closeIdleConnections(), 100)
  const late = setTimeout(async () => {
    const logger = await app.container.make('logger')
    logger.warn('Cut off requests that were not done when stopping')
    http.closeAllConnections()
  }, timeLeft())
  http.once('close', () => {
    clearInterval(idle)
    clearTimeout(late)
  })
}

/**
 * Waits for what requests and jobs have started. Call it when no more of them
 * run, and before the database, Redis and mail connections close.
 */
export async function finishWork(): Promise<void> {
  const { laterWorkSettled, unfinishedWork } = await import('#services/system/after_answer_service')
  const { mailsSettled, unsentMails } = await import('#services/mail/mail_service')
  const { pushesSettled } = await import('#services/alerts/push_delivery_service')

  const everything = async () => {
    // First, as it starts mails and pushes, and maybe more of itself
    while (unfinishedWork().length > 0) await laterWorkSettled()
    await Promise.all([mailsSettled(), pushesSettled()])
  }
  if (!(await doneInTime(everything()))) {
    // Only kinds, never to whom. A push is not lost: the worker sends it again
    const logger = await app.container.make('logger')
    logger.warn(
      { mails: unsentMails(), later_work: unfinishedWork() },
      'Gave up unfinished work when stopping'
    )
  }
  endAfter(STOP.closing)
}
