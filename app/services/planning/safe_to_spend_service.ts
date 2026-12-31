import { currentMonth, monthRange } from '#utils/dates'
import { ownTotals } from '#services/accounts/account_service'
import { savingsTarget } from '#services/planning/budget_service'
import { ownUnpaidOccurrences } from '#services/planning/scheduled_item_service'
import type { PersonRef } from '#services/households/member'

/**
 * Safe to spend: the money in a person's bank, wallets and cash, minus what is
 * already spoken for. It is about their own accounts in all their households, so
 * it is the same whichever one is open. All amounts are paisa.
 */
export type SafeToSpend = {
  money: number
  /**
   * Their unpaid scheduled costs due up to the end of this month, overdue ones
   * too (see "ownUnpaidOccurrences")
   */
  scheduled: number
  /** The full debt on their cards, not only what is billed */
  cardsOwed: number
  /** Their savings target of this month, 0 without one */
  savings: number
  /** Money minus the three above. Negative when more is spoken for than there is. */
  result: number
}

/** Card bills are not subtracted: "cardsOwed" has them */
export async function safeToSpend(
  person: PersonRef,
  { now }: { now?: Date } = {}
): Promise<SafeToSpend> {
  const month = currentMonth(now)
  const { money, cardsOwed } = await ownTotals(person)
  const unpaid = await ownUnpaidOccurrences(person, { to: monthRange(month).end })
  const scheduled = unpaid.reduce((sum, { item }) => sum + item.amount, 0)
  const savings = (await savingsTarget(person, month)) ?? 0

  return { money, scheduled, cardsOwed, savings, result: money - scheduled - cardsOwed - savings }
}
