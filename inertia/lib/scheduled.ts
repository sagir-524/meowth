/** How scheduled costs and their due dates are worded */
import { formatDate } from '~/lib/months'

export const frequencies = [
  { value: 'once', label: 'Once' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'yearly', label: 'Every year' },
] as const

export type Frequency = (typeof frequencies)[number]['value']

export function frequencyLabel(value: string) {
  return frequencies.find((item) => item.value === value)!.label
}

export function longDate(date: string) {
  return formatDate(date, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** "Due today", "Overdue since 3 Mar 2026". Both dates are "YYYY-MM-DD". */
export function dueText(dueOn: string, today: string) {
  const days = (Date.parse(dueOn) - Date.parse(today)) / 86_400_000
  if (days < 0) return `Overdue since ${longDate(dueOn)}`
  if (days === 0) return 'Due today'
  if (days === 1) return 'Due tomorrow'
  return `Due ${longDate(dueOn)}`
}

/** A row of app/services/planning/upcoming_service.ts */
export type UpcomingRow =
  | {
      kind: 'cost'
      itemId: number
      name: string
      amount: number
      personalFor: { id: number; name: string } | null
      dueOn: string
      payable: boolean
    }
  | {
      kind: 'card'
      accountId: number
      name: string
      userId: number
      owner: string
      amount: number
      dueOn: string
      overdueSince: string | null
      overdueAmount: number
      final: boolean
    }
