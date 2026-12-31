import ScheduledItem from '#models/scheduled_item'
import ScheduledPayment from '#models/scheduled_payment'
import type Transaction from '#models/transaction'
import { occurrence, occurrencesBetween } from '#utils/dates'
import type { HouseholdRef } from '#services/members/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Which due dates of a scheduled item are unpaid. It is here and not with the
 * scheduled costs because those use the ledger, and deleting an expense has to make
 * its date unpaid again. So it must not import "ledger_service.ts".
 *
 * Unpaid are all dates of the schedule, from its anchor on, that have no
 * payment, and every "reopened" date: a "scheduled_payments" row whose expense
 * was deleted. The row stays because the schedule may have been moved since, so
 * that it no longer has that date. "next_due_on" is always the first of these.
 */

type Schedule = Pick<ScheduledItem, 'anchorOn' | 'frequency'>

type Payment = Pick<ScheduledPayment, 'dueOn' | 'transactionId'>

/** The first unpaid due date, or null if a one-off is paid */
export function firstUnpaidDate(
  { anchorOn, frequency }: Schedule,
  payments: Payment[]
): string | null {
  const { paid, reopened } = split(payments)

  let index = 0
  let next = occurrence(anchorOn, frequency, index)
  while (next !== null && paid.has(next)) next = occurrence(anchorOn, frequency, ++index)

  const dates = next === null ? reopened : [...reopened, next]
  return dates.sort()[0] ?? null
}

/** The unpaid due dates up to "to", or between "from" and "to", oldest first */
export function unpaidDates(
  { anchorOn, frequency }: Schedule,
  payments: Payment[],
  { from, to }: { from?: string; to: string }
): string[] {
  const { paid, reopened } = split(payments)
  const scheduled = occurrencesBetween(anchorOn, frequency, { from: from ?? anchorOn, to })

  return [
    ...new Set([
      ...scheduled.filter((date) => !paid.has(date)),
      ...reopened.filter((date) => date <= to && (!from || date >= from)),
    ]),
  ].sort()
}

/** Call it with the item locked, after its payments or schedule have changed */
export async function saveNextDue(item: ScheduledItem, client: TransactionClientContract) {
  const payments = await ScheduledPayment.query({ client }).where('scheduledItemId', item.id)

  await item.merge({ nextDueOn: firstUnpaidDate(item, payments) }).save()
}

type PaidDate = { payment: ScheduledPayment; item: ScheduledItem }

/**
 * Locks the scheduled item that an entry paid, if there is one. For the ledger,
 * which has locked the entry. The database makes sure that the payment and its
 * item are of the entry's household.
 */
export async function lockPaymentOf(
  entry: Transaction,
  client: TransactionClientContract
): Promise<PaidDate | null> {
  const payment = await ScheduledPayment.findBy('transactionId', entry.id, { client })
  if (!payment) return null

  const item = await ScheduledItem.query({ client })
    .where('id', payment.scheduledItemId)
    .forUpdate()
    .first()
  // Deleted while this waited, along with its payments
  return item && { payment, item }
}

/** Makes that due date unpaid again. Call it before the entry is deleted. */
export async function reopenPayment(
  { payment, item }: PaidDate,
  client: TransactionClientContract
) {
  await payment.merge({ transactionId: null }).save()
  await saveNextDue(item, client)
}

/** The name of the scheduled cost that an expense of the household paid, or null */
export async function costPaidBy(
  { householdId }: HouseholdRef,
  entryId: number
): Promise<string | null> {
  const payment = await ScheduledPayment.findBy({ transactionId: entryId, householdId })
  const item = payment && (await ScheduledItem.find(payment.scheduledItemId))

  return item?.name ?? null
}

function split(payments: Payment[]) {
  return {
    paid: new Set(payments.filter((one) => one.transactionId !== null).map(({ dueOn }) => dueOn)),
    reopened: payments.filter((one) => one.transactionId === null).map(({ dueOn }) => dueOn),
  }
}
