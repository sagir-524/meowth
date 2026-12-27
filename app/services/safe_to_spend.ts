import { currentMonth, monthRange } from '#services/dates'
import { savingsTarget } from '#services/budgets'
import { unpaidOccurrences } from '#services/scheduled_items'
import type { HouseholdRef } from '#services/households'

/**
 * Safe to spend: the money in bank, wallets and cash, minus what is already
 * spoken for. All amounts are paisa.
 */
export type SafeToSpend = {
  money: number
  /** Unpaid scheduled costs due up to the end of this month, overdue ones too */
  scheduled: number
  /** The full debt on cards, not only what is billed */
  cardsOwed: number
  /** This month's savings target, 0 without one */
  savings: number
  /** Money minus the three above. Negative when more is spoken for than there is. */
  result: number
}

/**
 * Takes the totals of "accountOverview", which the caller has loaded already.
 * Card bills are not subtracted: "cardsOwed" has them. The scheduled costs are
 * those of the open household for now. Task 1.6 makes all of this personal.
 */
export async function safeToSpend(
  household: HouseholdRef,
  { money, cardsOwed }: { money: number; cardsOwed: number },
  { now }: { now?: Date } = {}
): Promise<SafeToSpend> {
  const month = currentMonth(now)
  const unpaid = await unpaidOccurrences(household, { to: monthRange(month).end })
  const scheduled = unpaid.reduce((sum, { item }) => sum + item.amount, 0)
  const savings = (await savingsTarget(household, month)) ?? 0

  return { money, scheduled, cardsOwed, savings, result: money - scheduled - cardsOwed - savings }
}
