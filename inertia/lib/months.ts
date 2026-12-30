/** Showing and stepping through dates and months, which are plain text */

/** The first and last day of a time, both included, as "YYYY-MM-DD" */
export type Period = { start: string; end: string }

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

const day = (date: string, year = true) =>
  formatDate(date, { day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) })

/** "28 Nov – 27 Dec 2026", with the first year too if it is another one */
export function periodName({ start, end }: Period) {
  if (start === end) return day(end)
  return `${day(start, start.slice(0, 4) !== end.slice(0, 4))} – ${day(end)}`
}

/** For a sentence: "from 28 Nov 2026 to 27 Dec 2026" */
export function inPeriod({ start, end }: Period) {
  return start === end ? `on ${day(end)}` : `from ${day(start)} to ${day(end)}`
}
