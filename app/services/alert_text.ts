import { formatTaka } from '#services/money'

/**
 * What a limit alert says. The toast, the notification list and web push all
 * use it, on both sides, so keep it free of server imports.
 */

/** The live channel that every signed-in screen listens to */
export const ALERT_CHANNEL = 'alerts'

/** One alert, as it is sent out. All of it is visible to everyone signed in. */
export type AlertMessage = {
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

export function alertTitle({ categoryName, total, limitAmount }: AlertMessage): string {
  return total > limitAmount ? `Over the ${categoryName} limit` : `${categoryName} limit reached`
}

export function alertBody(alert: AlertMessage): string {
  const { total, limitAmount, month, creatorName, amount, expenseCategoryName } = alert
  const over = total > limitAmount ? `, ${taka(total - limitAmount)} over` : ''
  const name = new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-01`))

  return (
    `${taka(total)} of ${taka(limitAmount)} spent in ${name}${over}. ` +
    `${creatorName} added ${taka(amount)} for ${expenseCategoryName}.`
  )
}

function taka(paisa: number) {
  return `৳${formatTaka(paisa)}`
}
