import db from '@adonisjs/lucid/services/db'
import { deliverAlerts, saveAlert } from '#services/alert_delivery'
import { cardBills } from '#services/card_bills'
import { addDays, currentHour, endOfDay, previousDay, today } from '#services/dates'
import { unpaidOccurrences } from '#services/scheduled_items'
import type Notification from '#models/notification'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Daily reminders of scheduled costs and card bills: one some days before the
 * due date and one on it, unless it is paid by then.
 *
 * The worker calls "runReminders" every minute rather than planning a job in
 * Redis, so that a day the worker was off for a while is made up for.
 */

/** In Bangladesh */
const START_HOUR = 8
const DAYS_BEFORE = 3

/** After a longer pause, what was due before this many days is not reminded of */
const CATCH_UP_DAYS = 14

/**
 * Makes the reminders of today, from 08:00 on, unless that has been done. They
 * are saved in one transaction with the day itself, so of two runs at once the
 * second waits for the first and then finds the day done.
 */
export async function runReminders(now = new Date()): Promise<Notification[]> {
  const day = today(now)
  if (currentHour(now) < START_HOUR) return []
  // Spares most runs the transaction
  if (await db.from('reminder_days').where({ day }).first()) return []

  const reminders = await db.transaction(async (client) => {
    const { rowCount } = await client.rawQuery(
      'insert into reminder_days (day, created_at) values (?, ?) on conflict (day) do nothing',
      [day, now]
    )
    return rowCount === 0 ? [] : saveReminders(day, client)
  })
  await deliverAlerts(reminders)

  return reminders
}

async function saveReminders(day: string, client: TransactionClientContract) {
  const { due, before } = periods(day, await lastDay(day, client))
  // In one go, so that the items are locked in id order
  const both = { from: due.from, to: before.to }
  const isWanted = ({ dueOn }: { dueOn: string }) => dueOn <= due.to || dueOn >= before.from
  const reminders: Notification[] = []
  const save = async (columns: Parameters<typeof saveAlert>[0]) => {
    // Tomorrow the text would be wrong
    reminders.push(await saveAlert({ ...columns, madeOn: day }, endOfDay(day), client))
  }

  // Locked, so that none is paid or deleted before its reminder is saved
  const costs = await unpaidOccurrences('all', both, { client, lock: true })
  for (const { item, dueOn } of costs.filter(isWanted)) {
    const { id, name, amount } = item
    await save({ kind: 'cost_due', scheduledItemId: id, name, amount, dueOn })
  }
  const bills = await cardBills('all', both, { client })
  for (const { account, dueOn, unpaid } of bills.filter(isWanted)) {
    if (unpaid === 0) continue
    const { id, name } = account
    await save({ kind: 'card_due', accountId: id, name, amount: unpaid, dueOn })
  }

  return reminders
}

/**
 * The due dates to remind of today, when "last" is the last day that had its
 * reminders. Usually that is yesterday, and each period is a single day. After a
 * pause they also have the dates that were missed.
 */
export function periods(day: string, last: string) {
  const missed = addDays(last, DAYS_BEFORE + 1)
  const tomorrow = addDays(day, 1)

  return {
    due: { from: addDays(last, 1), to: day },
    before: { from: missed > tomorrow ? missed : tomorrow, to: addDays(day, DAYS_BEFORE) },
  }
}

/** Yesterday if there is none, so that a first run does not remind of the past */
async function lastDay(day: string, client: TransactionClientContract): Promise<string> {
  const row: { last: string | null } = await client
    .from('reminder_days')
    .where('day', '<', day)
    .max('day as last')
    .first()
  const earliest = addDays(day, -CATCH_UP_DAYS)

  if (!row.last) return previousDay(day)
  return row.last > earliest ? row.last : earliest
}
