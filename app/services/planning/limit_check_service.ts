import Category from '#models/category'
import LimitCheck from '#models/limit_check'
import Transaction from '#models/transaction'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { limitStatuses } from '#services/planning/budget_service'
import { deliverAlerts, saveAlert } from '#services/alerts/alert_delivery_service'
import { findMemberIds } from '#services/households/household_member_service'
import { spendingOf } from '#services/planning/limit_check_queue_service'
import type Notification from '#models/notification'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * The worker's side of limit alerts: turns the changes noted by the ledger into
 * alerts (see app/services/planning/limit_check_queue_service.ts).
 *
 * A check looks at the totals of this moment, not of when the expense was
 * saved. Two people saving at once cannot see each other's expense yet, but
 * each check runs after its own commit, so the check of whoever commits last
 * sees both.
 */

/** From the change to the expense. A later web push would look like news. */
const SEND_WITHIN_HOURS = 6

/** How long a finished check is kept */
const KEEP_DAYS = 30

/**
 * Checks the limits of one changed expense, saves an alert for each limit that
 * it reached, and marks the check as done, all in one transaction. So it can be
 * repeated, or run twice at once: only one run finds the check unfinished.
 */
export async function runLimitCheck(id: number): Promise<Notification[]> {
  const alerts = await db.transaction(async (client) => {
    const found = await LimitCheck.find(id, { client })
    if (!found) return []

    // The entry before its check, the order in which deleting an entry locks them
    const entry = await Transaction.query({ client })
      .where('id', found.transactionId)
      .forShare()
      .first()
    const check = await LimitCheck.query({ client })
      .where('id', id)
      .whereNull('doneAt')
      .forUpdate()
      .first()
    if (!entry || !check) return []

    const saved = await saveAlerts(check, entry, client)
    await check.merge({ doneAt: DateTime.now() }).save()

    return saved
  })

  await deliverAlerts(alerts)

  return alerts
}

/**
 * Runs every unfinished check, for when a job was lost or never queued, and
 * removes old finished ones. Safe beside the jobs themselves. Stops early once
 * the signal is aborted.
 */
export async function sweepLimitChecks(signal?: AbortSignal): Promise<void> {
  const checks = await LimitCheck.query().select('id').whereNull('doneAt').orderBy('id')
  for (const { id } of checks) {
    if (signal?.aborted) return
    try {
      await runLimitCheck(id)
    } catch (error) {
      logger.error({ err: error, limitCheckId: id }, 'Could not check limits')
    }
  }

  await LimitCheck.query()
    .where('doneAt', '<', DateTime.now().minus({ days: KEEP_DAYS }).toJSDate())
    .delete()
}

async function saveAlerts(
  check: LimitCheck,
  entry: Transaction,
  client: TransactionClientContract
): Promise<Notification[]> {
  const spending = spendingOf(entry)
  if (!spending) return []

  const { amount, categoryId, month } = spending
  // The worker has no person, so the household is that of the expense
  const { householdId } = entry
  const category = await Category.findOrFail(categoryId, { client })
  const limits = await limitStatuses({ householdId }, categoryId, month, { client })
  const reached = limits.filter((limit) => limit.reached)
  if (reached.length === 0) return []

  // What the expense already added to a limit before it was changed
  const previous = await previousCategories(check, client)
  const before = (limitCategoryId: number) =>
    check.previousMonth === month && previous.includes(limitCategoryId) ? check.previousAmount! : 0

  const audience = {
    recipients: await findMemberIds({ householdId }, client),
    expiresAt: check.createdAt.plus({ hours: SEND_WITHIN_HOURS }),
  }
  const alerts: Notification[] = []
  for (const limit of reached) {
    if (amount <= before(limit.categoryId)) continue

    const alert = await saveAlert(
      {
        kind: 'limit',
        householdId,
        limitCheckId: check.id,
        transactionId: entry.id,
        categoryId: limit.categoryId,
        categoryName: limit.name,
        expenseCategoryName: category.name,
        amount,
        total: limit.spent,
        limitAmount: limit.limit,
        month,
        createdBy: entry.createdBy,
      },
      audience,
      client
    )
    alerts.push(alert)
  }

  return alerts
}

/** The category the expense was in, and its parent, whose limits it counted toward */
async function previousCategories(check: LimitCheck, client: TransactionClientContract) {
  const id = check.previousCategoryId
  if (id === null) return []

  // It may have been deleted since
  const category = await Category.find(id, { client })
  return [id, category?.parentId ?? null]
}
