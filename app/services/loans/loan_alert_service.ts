import Loan from '#models/loan'
import { DateTime } from 'luxon'
import { viewersOfLoan } from '#services/access/account_access_service'
import { saveAlert } from '#services/alerts/alert_delivery_service'
import { repaymentsOf } from '#services/loans/loan_service'
import type Notification from '#models/notification'
import type Transaction from '#models/transaction'
import type { Member } from '#services/households/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Notifications about loans: one for those who can see a loan since it was shared with
 * them, and one for those who see it when a repayment is recorded. Never for whoever
 * did it. Call these in the transaction of the write, with the loan locked, and hand
 * the alert to "deliverAlerts" after the commit. Null means that there is nobody to tell.
 *
 * An alert stays saved when someone loses sight of the loan. "currentCopies" leaves it
 * out for as long as that is so.
 */

/** Later, a web push would look like news */
const SEND_WITHIN_HOURS = 24

/** "recipients" are those who can see the loan now and could not before */
export async function saveSharedAlert(
  loan: Loan,
  recipients: number[],
  member: Member,
  client: TransactionClientContract
): Promise<Notification | null> {
  return save('loan_shared', loan, loan.amount, recipients, member, client)
}

/** "entry" is the repayment, which has to be saved already */
export async function saveRepaidAlert(
  entry: Pick<Transaction, 'loanId' | 'amount'>,
  member: Member,
  client: TransactionClientContract
): Promise<Notification | null> {
  const loan = await Loan.findOrFail(entry.loanId!, { client })
  const viewers = await viewersOfLoan(loan, client)
  const others = viewers.filter((id) => id !== member.id)

  return save('loan_repaid', loan, entry.amount, others, member, client)
}

async function save(
  kind: 'loan_shared' | 'loan_repaid',
  loan: Loan,
  amount: number,
  recipients: number[],
  member: Member,
  client: TransactionClientContract
) {
  if (recipients.length === 0) return null

  const { total } = await repaymentsOf(loan.id, client)

  return saveAlert(
    {
      kind,
      householdId: loan.householdId,
      loanId: loan.id,
      name: loan.person,
      amount,
      outstanding: loan.amount - total,
      createdBy: member.id,
    },
    { recipients, expiresAt: DateTime.now().plus({ hours: SEND_WITHIN_HOURS }) },
    client
  )
}
