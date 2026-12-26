import { DateTime } from 'luxon'

/**
 * Plain dates are "YYYY-MM-DD" text and months are "YYYY-MM" text, so neither
 * can shift with a time zone. Only "today" and "this month" depend on one, and
 * that is always Bangladesh time. Tests pass their own "now".
 */
export const TIME_ZONE = 'Asia/Dhaka'

const DATE = 'yyyy-MM-dd'
const MONTH = 'yyyy-MM'

export function today(now: Date = new Date()): string {
  return inDhaka(now).toFormat(DATE)
}

export function currentMonth(now: Date = new Date()): string {
  return inDhaka(now).toFormat(MONTH)
}

/** The month of a "YYYY-MM-DD" date */
export function monthOf(date: string): string {
  return date.slice(0, 7)
}

export function previousDay(date: string): string {
  return read(date, DATE).minus({ days: 1 }).toFormat(DATE)
}

export function isDate(text: string): boolean {
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(text) && read(text, DATE).isValid
}

export function isMonth(text: string): boolean {
  return /^[1-9]\d{3}-\d{2}$/.test(text) && read(text, MONTH).isValid
}

/**
 * The first and last day of a month, both included
 */
export function monthRange(month: string): { start: string; end: string } {
  const start = readMonth(month)

  return { start: start.toFormat(DATE), end: start.endOf('month').toFormat(DATE) }
}

export function previousMonth(month: string): string {
  return readMonth(month).minus({ months: 1 }).toFormat(MONTH)
}

export function nextMonth(month: string): string {
  return readMonth(month).plus({ months: 1 }).toFormat(MONTH)
}

function inDhaka(now: Date) {
  return DateTime.fromJSDate(now, { zone: TIME_ZONE })
}

function read(text: string, format: string) {
  return DateTime.fromFormat(text, format, { zone: 'utc' })
}

function readMonth(month: string) {
  if (!isMonth(month)) {
    throw new RangeError(`"${month}" is not a month in the form YYYY-MM`)
  }

  return read(month, MONTH)
}
