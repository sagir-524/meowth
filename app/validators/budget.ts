import vine, { SimpleMessagesProvider } from '@vinejs/vine'
import { taka } from '#validators/money'
import { currentMonth, isMonth, nextMonth } from '#services/dates'

/** The budget page's month, as the reports page reads its own */
const FIRST_MONTH = '1001-01'
/** People plan ahead, but not further than this */
const MONTHS_AHEAD = 12

/** The latest month the budget page shows, 12 months after "now" */
export function lastBudgetMonth(now: string = currentMonth()): string {
  let last = now
  for (let i = 0; i < MONTHS_AHEAD; i++) last = nextMonth(last)

  return last
}

/**
 * The budget page's month from the query string. A bad month, or one more than
 * 12 months ahead, is ignored and this month is shown.
 */
export function readBudgetMonth(query: Record<string, unknown>, now: string = currentMonth()) {
  const month = typeof query.month === 'string' ? query.month : ''
  const usable = isMonth(month) && month >= FIRST_MONTH && month <= lastBudgetMonth(now)

  return usable ? month : now
}

const messagesProvider = new SimpleMessagesProvider(
  {
    'required': 'Enter the {{ field }}',
    'scope.enum': 'Choose when this limit applies',
    'month.required': 'Choose a valid month',
    'month.string': 'Choose a valid month',
  },
  {
    amount: 'amount',
    scope: 'scope',
    month: 'month',
  }
)

/** The limit form: a usual limit from this month on, or the viewed month only */
export const limitValidator = vine.create({
  scope: vine.enum(['every', 'month'] as const),
  month: vine.string(),
  amount: taka(),
})
limitValidator.messagesProvider = messagesProvider

export const savingsValidator = vine.create({ amount: taka() })
savingsValidator.messagesProvider = messagesProvider
