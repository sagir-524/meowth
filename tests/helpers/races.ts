import db from '@adonisjs/lucid/services/db'
import { waitForLocks } from '#tests/helpers/ledger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** For tests of two requests at once, which commit and so delete their rows after each */

/** For people. Whatever else PostgreSQL says is a mistake, but for those below */
const FOR_PEOPLE = [
  ...[
    'HouseholdException',
    'InvitationException',
    'LedgerException',
    'LoanException',
    'ScheduledItemException',
  ],
  ...[
    'CategoryException',
    'BudgetException',
    'AccountException',
    'AccessException',
    'AttachmentException',
  ],
  'PasswordException',
]
/** The exception handler has words for it when the household is gone */
const MISSING_ROW = '23503'
/** And for a person who has deleted their login, whom a request may also not find */
const NOT_DELETED = 'users_not_deleted'
const NOT_FOUND = 'E_ROW_NOT_FOUND'

export type Work = () => Promise<unknown>

/** What each says, null if it was done */
export async function messages(work: Promise<unknown>[]) {
  const settled = await Promise.allSettled(work)
  return settled.map((one) => {
    if (one.status === 'fulfilled') return null
    const { name, message, code, constraint } = one.reason as Error & {
      code?: string
      constraint?: string
    }
    if (code === MISSING_ROW) return 'gone'
    if (constraint === NOT_DELETED || code === NOT_FOUND) return 'deleted'
    if (!FOR_PEOPLE.includes(name)) throw one.reason
    return message
  })
}

/** Starts each once the ones before it wait for a lock that "hold" takes, and lets them go */
export async function behind(
  hold: (client: TransactionClientContract) => Promise<unknown>,
  ...work: Work[]
) {
  const client = await db.transaction()
  try {
    await hold(client)
    const running: Promise<unknown>[] = []
    for (const start of work) {
      running.push(start())
      running.at(-1)!.catch(() => {})
      await waitForLocks(running.length)
    }
    await client.commit()
    return await messages(running)
  } finally {
    if (!client.isCompleted) await client.rollback()
  }
}
