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

/** The hour of the day in Bangladesh, 0 to 23 */
export function currentHour(now: Date = new Date()): number {
  return inDhaka(now).hour
}

/** The moment a day ends in Bangladesh */
export function endOfDay(date: string): DateTime {
  return DateTime.fromFormat(date, DATE, { zone: TIME_ZONE }).plus({ days: 1 })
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

/** A date for messages, such as "5 February 2026" */
export function dateText(date: string): string {
  return DateTime.fromISO(date, { locale: 'en' }).toFormat('d LLLL yyyy')
}

export function addDays(date: string, days: number): string {
  return read(date, DATE).plus({ days }).toFormat(DATE)
}

/** The date with this day of the month, or its last day if the month is shorter */
export function dayInMonth(month: string, day: number): string {
  const start = readMonth(month)

  return start.set({ day: Math.min(day, start.daysInMonth!) }).toFormat(DATE)
}

export type Frequency = 'once' | 'weekly' | 'monthly' | 'yearly'

const UNITS = { weekly: 'weeks', monthly: 'months', yearly: 'years' } as const

/**
 * A date that repeats from "anchor" on, where 0 is the anchor itself. Null
 * after the only date of "once".
 *
 * Always counted from the anchor: in a shorter month it is the last day, and
 * the 31st or 29 February comes back after that.
 */
export function occurrence(anchor: string, frequency: Frequency, index: number): string | null {
  if (frequency === 'once') return index === 0 ? anchor : null

  return read(anchor, DATE)
    .plus({ [UNITS[frequency]]: index })
    .toFormat(DATE)
}

/** The dates of a schedule in a period, both ends included, oldest first */
export function occurrencesBetween(
  anchor: string,
  frequency: Frequency,
  { from, to }: { from: string; to: string }
): string[] {
  let index = 0
  if (frequency !== 'once' && from > anchor) {
    // Straight to the last one that is not after "from"
    const unit = UNITS[frequency]
    index = Math.floor(read(from, DATE).diff(read(anchor, DATE), unit).as(unit))
  }

  const dates: string[] = []
  for (; ; index++) {
    const date = occurrence(anchor, frequency, index)
    if (date === null || date > to) return dates
    if (date >= from) dates.push(date)
  }
}

export function isDate(text: string): boolean {
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(text) && read(text, DATE).isValid
}

export function isMonth(text: string): boolean {
  return /^[1-9]\d{3}-\d{2}$/.test(text) && read(text, MONTH).isValid
}

/** Its first and last day, both included */
export type Period = { start: string; end: string }

/**
 * The first and last day of a month, both included
 */
export function monthRange(month: string): Period {
  const start = readMonth(month)

  return { start: start.toFormat(DATE), end: start.endOf('month').toFormat(DATE) }
}

export function previousMonth(month: string): string {
  return readMonth(month).minus({ months: 1 }).toFormat(MONTH)
}

export function nextMonth(month: string): string {
  return readMonth(month).plus({ months: 1 }).toFormat(MONTH)
}

/** In a shorter month it is the last day */
export function addMonths(date: string, months: number): string {
  return read(date, DATE).plus({ months }).toFormat(DATE)
}

/**
 * The period that ends the day before this one starts. A period of whole months, such
 * as the 28th to the 27th, moves by that many months, any other by as many days.
 */
export function previousPeriod(period: Period): Period {
  const months = wholeMonths(period)

  return {
    start: months ? addMonths(period.start, -months) : addDays(period.start, -lengthOf(period)),
    end: previousDay(period.start),
  }
}

/** The period that starts the day after this one ends, as long as "previousPeriod" says */
export function nextPeriod(period: Period): Period {
  const months = wholeMonths(period)

  return {
    start: addDays(period.end, 1),
    // Counted from the first day, so that a short month in between shortens nothing else
    end: months
      ? previousDay(addMonths(period.start, 2 * months))
      : addDays(period.end, lengthOf(period)),
  }
}

/**
 * The periods before and after one, to step to. "next" is null when it has not started,
 * as nothing can have been entered in it.
 */
export function aroundPeriod(
  period: Period,
  now: string = today()
): { previous: Period; next: Period | null } {
  const next = nextPeriod(period)

  return { previous: previousPeriod(period), next: next.start > now ? null : next }
}

/** How many whole months a period has, or 0 when it is not made of whole months */
function wholeMonths({ start, end }: Period): number {
  const from = read(start, DATE)
  const until = read(end, DATE).plus({ days: 1 })
  const months = (until.year - from.year) * 12 + until.month - from.month

  return months > 0 && from.plus({ months }).equals(until) ? months : 0
}

/** In days */
function lengthOf({ start, end }: Period): number {
  return read(end, DATE).diff(read(start, DATE), 'days').days + 1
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
