/** Showing and stepping through dates and months, which are plain text */

/** "2026-01" shifted by -1 is "2025-12" */
export function shiftMonth(month: string, by: number) {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7)
}

export function formatDate(date: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(date))
}

/** "March 2026", or "Mar 2026" when short */
export function monthName(month: string, length: 'long' | 'short' = 'long') {
  return formatDate(`${month}-01`, { month: length, year: 'numeric' })
}
