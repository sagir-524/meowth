import Household from '#models/household'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { viewersOf } from '#services/access/account_access_service'
import { deliverAlerts, saveAlert } from '#services/alerts/alert_delivery_service'
import { cardBills } from '#services/accounts/card_bill_service'
import { addDays, currentHour, endOfDay, previousDay, today } from '#utils/dates'
import { findMemberIds } from '#services/households/household_member_service'
import { unpaidOccurrences } from '#services/planning/scheduled_item_service'
import type Notification from '#models/notification'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Daily reminders of scheduled costs and card bills: one some days before the
 * due date and one on it, unless it is paid by then. Those of costs go to the
 * members of the household, and those of a card once to its owner and to everyone
 * who can see its balance in some household, however many they share.
 *
 * Each household is a series of days of its own ("reminder_days"), and all cards
 * together are one more. So one that fails is made up for later, alone.
 *
 * The worker calls "runReminders" every minute rather than planning a job in
 * Redis, so that a day the worker was off for a while is made up for.
 */

/** In Bangladesh */
const START_HOUR = 8
const DAYS_BEFORE = 3

/** After a longer pause, what was due before this many days is not reminded of */
const CATCH_UP_DAYS = 14

/** A household, or null for the cards of everyone */
type Series = number | null

/**
 * Makes the reminders of today, from 08:00 on, for every series that does not
 * have them yet. One that fails is logged and tried again by the next run. Stops
 * early once the signal is aborted.
 */
export async function runReminders(
  now = new Date(),
  signal?: AbortSignal
): Promise<Notification[]> {
  const day = today(now)
  if (currentHour(now) < START_HOUR) return []

  const reminders: Notification[] = []
  for (const series of await unfinishedSeries(day)) {
    if (signal?.aborted) break
    try {
      reminders.push(...(await runSeries(series, day, now)))
    } catch (error) {
      logger.error(
        { err: error, householdId: series, day },
        series === null
          ? 'Could not make the card reminders. Trying again in a minute'
          : 'Could not make the reminders of a household. Trying again in a minute'
      )
    }
  }
  // Together, so that a person gets one message for the day
  await deliverAlerts(reminders)

  return reminders
}

/**
 * The households whose day is not done, and then the cards. One query for all of
 * them, since it runs every minute and mostly finds nothing.
 */
async function unfinishedSeries(day: string): Promise<Series[]> {
  const rows: { series: Series }[] = await db
    .from('households')
    .leftJoin('reminder_days', (days) =>
      days.on('reminder_days.household_id', 'households.id').andOnVal('reminder_days.day', day)
    )
    .whereNull('reminder_days.id')
    .select('households.id as series')
    .unionAll((cards) =>
      cards
        .select(db.raw('null'))
        .whereNotExists((done) =>
          done.from('reminder_days').where({ day }).whereNull('household_id')
        )
    )

  return rows
    .map(({ series }) => series)
    .sort((a, b) => (a ?? Number.POSITIVE_INFINITY) - (b ?? Number.POSITIVE_INFINITY))
}

/**
 * Saves the reminders in one transaction with the day itself, so of two runs at
 * once the second waits for the first and then finds the day done.
 */
async function runSeries(series: Series, day: string, now: Date): Promise<Notification[]> {
  return db.transaction(async (client) => {
    if (series !== null) {
      // Before its costs, like whoever deletes it (household_deletion_service.ts). It may be gone
      const { rows } = await client.rawQuery('select id from households where id = ? for share', [
        series,
      ])
      if (rows.length === 0) return []
    }
    const added = await client
      .table('reminder_days')
      .insert({ household_id: series, day, created_at: now })
      .onConflict(['household_id', 'day'])
      .ignore()
      .returning('id')
    if (added.length === 0) return []

    const wanted = periods(day, await lastDay(series, day, client))
    return series === null
      ? remindOfCards(day, wanted, client)
      : remindOfCosts({ householdId: series }, day, wanted, client)
  })
}

type Periods = ReturnType<typeof periods>

async function remindOfCosts(
  household: { householdId: number },
  day: string,
  wanted: Periods,
  client: TransactionClientContract
) {
  // Locked, so that none is paid or deleted before its reminder is saved
  const costs = await unpaidOccurrences(household, span(wanted), { client, lock: true })
  const due = costs.filter(({ dueOn }) => isWanted(dueOn, wanted))
  if (due.length === 0) return []

  const recipients = await findMemberIds(household, client)
  const reminders: Notification[] = []
  for (const { item, dueOn } of due) {
    const { id, name, amount, householdId } = item
    const columns = { kind: 'cost_due', householdId, scheduledItemId: id, name, amount } as const
    reminders.push(await save({ ...columns, dueOn, madeOn: day }, recipients, client))
  }

  return reminders
}

/**
 * Locking: like every write, all accounts by id, and then the people. The order of the
 * reminders is that of the due dates, so they must not lock one after the other: someone
 * who leaves a household locks their accounts by id too, and themselves after that.
 */
async function remindOfCards(day: string, wanted: Periods, client: TransactionClientContract) {
  const bills = await cardBills('all', span(wanted), { client })
  const due = bills.filter(({ dueOn, unpaid }) => unpaid > 0 && isWanted(dueOn, wanted))
  // One is archived without its name once its owner has deleted their login
  const active: { rows: { id: number }[] } = await client.rawQuery(
    `select id from accounts where id = any(?) and archived_at is null order by id for share`,
    [due.map(({ account }) => account.id)]
  )
  const ids = new Set(active.rows.map(({ id }) => id))

  const told = []
  for (const bill of due.filter(({ account }) => ids.has(account.id))) {
    told.push({ ...bill, recipients: await viewersOf(bill.account, client) })
  }
  // Each alert locks its own, who are different people for each card
  await client.rawQuery('select id from users where id = any(?) order by id for share', [
    [...new Set(told.flatMap(({ recipients }) => recipients))],
  ])

  const reminders: Notification[] = []
  for (const { account, dueOn, unpaid, recipients } of told) {
    const { id, name } = account
    const columns = { kind: 'card_due', accountId: id, name, amount: unpaid } as const
    reminders.push(await save({ ...columns, dueOn, madeOn: day }, recipients, client))
  }

  return reminders
}

function save(
  columns: Parameters<typeof saveAlert>[0] & { madeOn: string },
  recipients: number[],
  client: TransactionClientContract
) {
  // Tomorrow the text would be wrong
  return saveAlert(columns, { recipients, expiresAt: endOfDay(columns.madeOn) }, client)
}

/** Both periods in one go, so that the items are locked in id order */
const span = ({ due, before }: Periods) => ({ from: due.from, to: before.to })

const isWanted = (dueOn: string, { due, before }: Periods) =>
  dueOn <= due.to || dueOn >= before.from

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

/** The last day before this one that a series had its reminders, or counts as if it had */
async function lastDay(
  series: Series,
  day: string,
  client: TransactionClientContract
): Promise<string> {
  const earlier = () => client.from('reminder_days').where('day', '<', day)
  const own: { last: string | null } = await earlier()
    .where((days) =>
      series === null ? days.whereNull('household_id') : days.where('household_id', series)
    )
    .max('day as last')
    .first()

  const earliest = addDays(day, -CATCH_UP_DAYS)
  const last = own.last ?? (await firstDay())
  return last > earliest ? last : earliest

  /** Without any day yet: yesterday, so that a first run does not remind of the past */
  async function firstDay() {
    const yesterday = previousDay(day)
    if (series === null || !(await earlier().first())) return yesterday

    // A household made while the worker was off has missed days too, but none
    // from before it was made
    const { createdAt } = await Household.findOrFail(series, { client })
    const beforeIt = previousDay(today(createdAt.toJSDate()))
    return beforeIt < yesterday ? beforeIt : yesterday
  }
}
