import { formatWithSign } from '#utils/money'

/**
 * What a notification says: a limit that was reached, a payment that is due, or
 * something about an invitation or a loan.
 * The toast, the notification list and web push all use it, on both sides, so
 * keep it free of server imports.
 */

/** The live channel of one person, which only they may listen to (start/transmit.ts) */
export const alertChannel = (userId: number) => `alerts/${userId}`

/** What every kind has */
type Alert = {
  id: number
  /**
   * The household it is about, for someone who belongs to several. Null for
   * anyone else, so the same alert can differ between two people. Always null
   * for a card, which belongs to a person, and for invitations, whose own words
   * name the household.
   */
  householdName: string | null
}

export type LimitAlert = Alert & {
  kind: 'limit'
  /** The category with the limit, or null once it is deleted */
  categoryId: number | null
  categoryName: string
  /** The category of the expense: the same, or one of its subcategories */
  expenseCategoryName: string
  /** Paisa, as are the total and the limit */
  amount: number
  total: number
  limitAmount: number
  /** YYYY-MM */
  month: string
  creatorName: string
}

export type ReminderAlert = Alert & {
  /** A scheduled cost, or the bill of a credit card */
  kind: 'cost_due' | 'card_due'
  /** The scheduled cost or the card, or null once it is deleted */
  scheduledItemId: number | null
  accountId: number | null
  /** Of the scheduled cost or the card */
  name: string
  /** Paisa: the cost, or what is unpaid of the bill */
  amount: number
  /** YYYY-MM-DD */
  dueOn: string
  /** The day it was made, which "tomorrow" and "today" refer to */
  madeOn: string
}

export type InvitationAlert = Alert & {
  /** Someone invited this person, or answered an invitation of theirs */
  kind: 'invited' | 'invite_accepted' | 'invite_declined'
  /** Null once the other person has deleted their login, which cannot be so for "invited" */
  invitationId: number | null
  household: string
  /** Of the other person. Their address if they gave no name, or have declined. */
  person: string
  /** Null once they have deleted their login. "person" is then "Deleted person" */
  personEmail: string | null
}

export type LoanAlert = Alert & {
  /** Someone shared a loan with this person, or recorded a repayment of one they see */
  kind: 'loan_shared' | 'loan_repaid'
  loanId: number
  /** Who the loan is with, as typed */
  person: string
  /** Paisa: of the loan when shared, of the repayment when repaid */
  amount: number
  /** Paisa still owed when the alert was made */
  outstanding: number
  /** Who shared it, or recorded the repayment */
  creatorName: string
}

/** One notification, as one person gets it. They may see all of it. */
export type AlertMessage = LimitAlert | ReminderAlert | InvitationAlert | LoanAlert

export const isInvitation = (alert: AlertMessage): alert is InvitationAlert =>
  alert.kind === 'invited' || alert.kind === 'invite_accepted' || alert.kind === 'invite_declined'

export const isLoan = (alert: AlertMessage): alert is LoanAlert =>
  alert.kind === 'loan_shared' || alert.kind === 'loan_repaid'

export function alertTitle(alert: AlertMessage): string {
  const title = titleOf(alert)
  return alert.householdName === null ? title : `${title} (${alert.householdName})`
}

function titleOf(alert: AlertMessage): string {
  if (alert.kind === 'limit') {
    const { categoryName, total, limitAmount } = alert
    return total > limitAmount ? `Over the ${categoryName} limit` : `${categoryName} limit reached`
  }
  if (isInvitation(alert)) {
    const household = `"${typed(alert.household) || 'Unnamed'}"`
    if (alert.kind === 'invited') return `Invitation to ${household}`
    return alert.kind === 'invite_accepted'
      ? `${nameOf(alert)} joined ${household}`
      : `Invitation to ${household} declined`
  }

  if (isLoan(alert)) {
    // Never who owes whom: the alert does not know which way the money went
    const person = typed(alert.person) || 'Unnamed'
    return alert.kind === 'loan_shared'
      ? `Loan with ${person} shared with you`
      : `Repayment on the loan with ${person}`
  }

  const { kind, name, dueOn, madeOn } = alert
  const subject = kind === 'card_due' ? `${name} card payment` : name
  const days = (Date.parse(dueOn) - Date.parse(madeOn)) / 86_400_000
  if (days < 0) {
    return `${subject} was due on ${format(dueOn, { day: 'numeric', month: 'short' })}`
  }
  if (days === 0) return `${subject} due today`
  return days === 1 ? `${subject} due tomorrow` : `${subject} due in ${days} days`
}

export function alertBody(alert: AlertMessage): string {
  if (isInvitation(alert)) {
    const { personEmail } = alert
    const email = personEmail === null ? nameOf(alert) : shortEmail(personEmail)
    if (alert.kind === 'invite_accepted') return `${email} accepted your invitation.`
    if (alert.kind === 'invite_declined') return `${email} does not want to join.`

    const name = nameOf(alert)
    const from = name === email ? email : `${name} (${email})`
    return `${from} invites you to share this household.`
  }
  if (isLoan(alert)) {
    const actor = typed(alert.creatorName) || 'Someone'
    const { amount, outstanding } = alert
    if (alert.kind === 'loan_shared') {
      const owed =
        outstanding === 0
          ? 'It is repaid in full.'
          : `${formatWithSign(outstanding)} of ${formatWithSign(amount)} is still owed.`
      return `${actor} shared it. ${owed}`
    }
    const owed =
      outstanding === 0 ? 'It is repaid in full.' : `${formatWithSign(outstanding)} is still owed.`
    return `${actor} recorded ${formatWithSign(amount)}. ${owed}`
  }
  if (alert.kind !== 'limit') {
    const date = format(alert.dueOn, { day: 'numeric', month: 'long', year: 'numeric' })
    return alert.kind === 'card_due'
      ? `${formatWithSign(alert.amount)} of the bill due on ${date} is still unpaid.`
      : `${formatWithSign(alert.amount)}, due on ${date}. Not marked as paid yet.`
  }

  const { total, limitAmount, month, creatorName, amount, expenseCategoryName } = alert
  const over = total > limitAmount ? `, ${formatWithSign(total - limitAmount)} over` : ''
  const name = format(`${month}-01`, { month: 'long', year: 'numeric' })

  return (
    `${formatWithSign(total)} of ${formatWithSign(limitAmount)} spent in ${name}${over}. ` +
    `${creatorName} added ${formatWithSign(amount)} for ${expenseCategoryName}.`
  )
}

/** Of a name that someone else chose */
const NAME_LENGTH = 40
const EMAIL_LENGTH = 60

const nameOf = ({ person, personEmail }: InvitationAlert) =>
  (person === personEmail ? '' : typed(person)) || shortEmail(personEmail ?? person)

/**
 * A name in words that reach someone who may not know whose it is, also on a locked
 * phone. So it cannot fill the screen, start a new line, turn the direction of the
 * text around it, or close the quotes that show where it ends.
 */
function typed(name: string) {
  const letters = [...onOneLine(name).replaceAll('"', "'")]

  return letters.length > NAME_LENGTH
    ? `${letters
        .slice(0, NAME_LENGTH - 1)
        .join('')
        .trimEnd()}…`
    : letters.join('')
}

/** Without what cannot be seen, but for the joiners that Bangla and emoji need */
function onOneLine(text: string) {
  return text
    .replace(/(?![\s\u200c\u200d])\p{C}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Shortened in the middle, as the end says where it is from */
function shortEmail(email: string) {
  const plain = onOneLine(email)

  return plain.length > EMAIL_LENGTH ? `${plain.slice(0, 19)}…${plain.slice(-40)}` : plain
}

/** A plain date is midnight UTC, wherever this runs */
function format(date: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(date))
}
