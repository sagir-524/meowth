/** Shapes of the budget page's props, and the wording of its figures */
import { taka } from '~/lib/money'

export type BudgetCategory = {
  categoryId: number
  name: string
  archived: boolean
  /** The limit that applies this month, or null */
  limit: number | null
  /** "override" with a null limit is "no limit this month" */
  source: 'default' | 'override' | null
  defaultLimit: number | null
  spent: number
  /** Limit minus spent: negative when overspent, null without a limit */
  saved: number | null
  reached: boolean
}

export type TopBudgetCategory = BudgetCategory & { subcategories: BudgetCategory[] }

export type BudgetOverview = {
  month: string
  categories: TopBudgetCategory[]
  totals: { limit: number; spent: number; saved: number; unlimited: number; expense: number }
  savings: {
    target: number | null
    net: number
    difference: number | null
    reached: boolean
  }
}

/** "৳500.00 left", "Limit reached" or "৳50.00 over" */
export function limitStatus(saved: number): string {
  if (saved < 0) return `${taka(-saved)} over`
  if (saved === 0) return 'Limit reached'

  return `${taka(saved)} left`
}

/** How much of a limit is used, capped at 100 for the bar */
export function usedPercent(spent: number, limit: number): number {
  return Math.min(100, Math.floor((spent / limit) * 100))
}
