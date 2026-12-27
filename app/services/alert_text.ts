import { formatTaka } from '#services/money'

/**
 * What a notification says: a limit that was reached, or a payment that is due.
 * The toast, the notification list and web push all use it, on both sides, so
 * keep it free of server imports.
 */

/** The live channel that every signed-in screen listens to */
export const ALERT_CHANNEL = 'alerts'

export type LimitAlert = {
  kind: 'limit'
  id: number
  /** The category with the limit, or null once it is deleted */
  categoryId: number | null
  categoryName: string
  /** The category of the expense: the same, or one of its subcategories */
  expenseCategoryName: string
  /** Paisa, as are the total and the limit */
  amount: number
  total: number
  limitAmount: number
  /** YYYY-MM */
  month: string
  creatorName: string
}

export type ReminderAlert = {
  /** A scheduled cost, or the bill of a credit card */
  kind: 'cost_due' | 'card_due'
  id: number
  /** The scheduled cost or the card, or null once it is deleted */
  scheduledItemId: number | null
  accountId: number | null
  /** Of the scheduled cost or the card */
  name: string
  /** Paisa: the cost, or what is unpaid of the bill */
  amount: number
  /** YYYY-MM-DD */
  dueOn: string
  /** The day it was made, which "tomorrow" and "today" refer to */
  madeOn: string
}

/** One notification, as it is sent out. All of it is visible to everyone signed in. */
export type AlertMessage = LimitAlert | ReminderAlert

export function alertTitle(alert: AlertMessage): string {
  if (alert.kind === 'limit') {
    const { categoryName, total, limitAmount } = alert
    return total > limitAmount ? `Over the ${categoryName} limit` : `${categoryName} limit reached`
  }

  const { kind, name, dueOn, madeOn } = alert
  const subject = kind === 'card_due' ? `${name} card payment` : name
  const days = (Date.parse(dueOn) - Date.parse(madeOn)) / 86_400_000
  if (days < 0) {
    return `${subject} was due on ${format(dueOn, { day: 'numeric', month: 'short' })}`
  }
  if (days === 0) return `${subject} due today`
  return days === 1 ? `${subject} due tomorrow` : `${subject} due in ${days} days`
}

export function alertBody(alert: AlertMessage): string {
  if (alert.kind !== 'limit') {
    const date = format(alert.dueOn, { day: 'numeric', month: 'long', year: 'numeric' })
    return alert.kind === 'card_due'
      ? `${taka(alert.amount)} of the bill due on ${date} is still unpaid.`
      : `${taka(alert.amount)}, due on ${date}. Not marked as paid yet.`
  }

  const { total, limitAmount, month, creatorName, amount, expenseCategoryName } = alert
  const over = total > limitAmount ? `, ${taka(total - limitAmount)} over` : ''
  const name = format(`${month}-01`, { month: 'long', year: 'numeric' })

  return (
    `${taka(total)} of ${taka(limitAmount)} spent in ${name}${over}. ` +
    `${creatorName} added ${taka(amount)} for ${expenseCategoryName}.`
  )
}

/** A plain date is midnight UTC, wherever this runs */
function format(date: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(date))
}

function taka(paisa: number) {
  return `৳${formatTaka(paisa)}`
}
