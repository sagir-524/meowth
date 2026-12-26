import { currentMonth, isMonth } from '#services/dates'
import type { CategoryKind } from '#services/categories'

/** The report reads the year before a month, which needs a four-digit year */
const FIRST_MONTH = '1001-01'

/**
 * The reports page's choices from the query string. As with the list's filters,
 * a bad value is ignored, and so is a month that has not started.
 */
export function readReportFilters(
  query: Record<string, unknown>,
  now: string = currentMonth()
): { month: string; kind: CategoryKind } {
  const month = typeof query.month === 'string' ? query.month : ''
  const usable = isMonth(month) && month >= FIRST_MONTH && month <= now

  return { month: usable ? month : now, kind: query.kind === 'income' ? 'income' : 'expense' }
}
