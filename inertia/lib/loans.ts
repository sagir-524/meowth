/** How loans and their entries are worded. The household shares them, hence "us" and "we". */
import type { Data } from '@generated/data'

export const directionLabel = (direction: Data.Loan['direction']) =>
  direction === 'lent' ? 'Lent' : 'Borrowed'

export const outstandingLabel = (direction: Data.Loan['direction']) =>
  direction === 'lent' ? 'Still owed to us' : 'We still owe'

/** "Lent to Rahim" or "Repaid to Karim" */
export function loanEntryTitle({ person, direction, part }: NonNullable<Data.Transaction['loan']>) {
  if (part === 'opening') {
    return direction === 'lent' ? `Lent to ${person}` : `Borrowed from ${person}`
  }
  return direction === 'lent' ? `Repaid by ${person}` : `Repaid to ${person}`
}

export const isOverdue = (loan: Data.Loan, today: string) =>
  !loan.settled && loan.dueOn !== null && loan.dueOn < today

/** For the length of the bar only */
export const repaidShare = (loan: Data.Loan) => `${(loan.repaid / loan.amount) * 100}%`
