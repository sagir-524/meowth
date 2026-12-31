import LimitCheck from '#models/limit_check'
import logger from '@adonisjs/core/services/logger'
import { monthOf } from '#utils/dates'
import type Transaction from '#models/transaction'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * The saving side of limit alerts. The ledger notes each change that can raise
 * a total in "limit_checks", in the same database transaction as the change,
 * and a job then tells the worker to check it (app/services/planning/limit_check_service.ts).
 *
 * The row is what counts. A job only makes the worker look at once, so it may
 * get lost: the worker also looks for unfinished rows by itself.
 */

/** What an entry counted toward limits: nothing (null) unless it is an expense */
export type Spending = { amount: number; categoryId: number; month: string }

export function spendingOf(
  entry: Pick<Transaction, 'type' | 'amount' | 'categoryId' | 'date'>
): Spending | null {
  if (entry.type !== 'expense' || entry.categoryId === null) return null

  return { amount: entry.amount, categoryId: entry.categoryId, month: monthOf(entry.date) }
}

/**
 * Call it with an entry just written and what it was before, or null for a new
 * one. Does nothing if the change cannot raise what is spent under any limit.
 */
export async function queueLimitCheck(
  entry: Transaction,
  before: Spending | null,
  client: TransactionClientContract
): Promise<void> {
  const now = spendingOf(entry)
  if (!now) return
  if (
    before &&
    now.amount <= before.amount &&
    now.categoryId === before.categoryId &&
    now.month === before.month
  ) {
    return
  }

  const { id } = await LimitCheck.create(
    {
      transactionId: entry.id,
      previousAmount: before?.amount ?? null,
      previousCategoryId: before?.categoryId ?? null,
      previousMonth: before?.month ?? null,
    },
    { client }
  )

  // Runs after the outermost transaction commits, and never if it rolls back.
  // The commit waits for its hooks, so this one must not return the promise:
  // while Redis is down, a dispatch takes many seconds to fail.
  client.after('commit', () => {
    void dispatch(id)
  })
}

async function dispatch(id: number) {
  try {
    // Imported here because the job needs services that need the ledger
    const { default: CheckLimits } = await import('#jobs/check_limits')
    await CheckLimits.dispatch({ id })
  } catch (error) {
    logger.warn(
      { err: error, limitCheckId: id },
      'Could not queue a limit check. The next sweep of the worker finds it'
    )
  }
}
