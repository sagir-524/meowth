import { addMonths, isDate, today, type Period } from '#services/dates'

/** Keeps every date that is worked out from a period a usable one */
const FIRST_DAY = '1901-01-01'
const MOST_MONTHS = 120

/**
 * The dates "from" and "to" in the query string, both included, or null when they are
 * no usable period. The reports page and the list of entries share this, so that a link
 * from one to the other always works.
 *
 * It may end after today, as a pay period that is still going does, but not start then.
 */
export function readPeriod(query: Record<string, unknown>, now: string = today()): Period | null {
  const { from, to } = query
  if (typeof from !== 'string' || typeof to !== 'string') return null
  if (!isDate(from) || !isDate(to)) return null
  if (from < FIRST_DAY || from > now || from > to) return null
  if (to >= addMonths(from, MOST_MONTHS)) return null

  return { start: from, end: to }
}
