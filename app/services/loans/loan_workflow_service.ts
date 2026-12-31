import { deliverAlerts } from '#services/alerts/alert_delivery_service'
import {
  type AttachmentChanges,
  removeFiles,
  saveWithAttachments,
  type Upload,
} from '#services/attachments/attachment_service'
import { saveRepaidAlert } from '#services/loans/loan_alert_service'
import { setSharing, type SharingInput } from '#services/loans/loan_sharing_service'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  deleteRepayment,
  type LoanInput,
  type NewLoanInput,
  type RepaymentInput,
  updateLoan,
  updateRepayment,
} from '#services/loans/loan_service'
import type Loan from '#models/loan'
import type Notification from '#models/notification'
import type Transaction from '#models/transaction'
import type { Member } from '#services/households/member'

/**
 * What the screens do with a loan in several steps: the change itself with its files, and
 * telling people. Each step has its rules in a service of its own; this one only puts
 * them in order. Files are removed and alerts delivered only after the commit.
 */

/** Saves a new loan and returns its id. One from before the app cannot have files. */
export async function recordLoan(
  input: NewLoanInput,
  files: Upload[],
  member: Member
): Promise<number> {
  if (input.predatesApp) {
    const { loan } = await createLoan(input, member)
    return loan.id
  }

  const opening = await saveWithAttachments(
    async (client) => {
      const saved = await createLoan(input, member, { client })
      return saved.opening!
    },
    { add: files, removeIds: [] },
    member
  )
  return opening.loanId!
}

/** Changes a loan and returns its opening entry, null for one from before the app */
export async function changeLoan(
  { id, predatesApp }: Pick<Loan, 'id' | 'predatesApp'>,
  input: LoanInput,
  files: AttachmentChanges,
  member: Member
): Promise<Transaction | null> {
  if (predatesApp) {
    await updateLoan(id, input, member)
    return null
  }

  return saveWithAttachments(
    async (client) => {
      const saved = await updateLoan(id, input, member, { client })
      return saved.opening!
    },
    files,
    member
  )
}

/** Changes who a loan is shared with, and tells those it is new to */
export async function shareLoan(id: number, input: SharingInput, member: Member): Promise<void> {
  const { alert } = await setSharing(id, input, member)
  if (alert) await deliverAlerts([alert])
}

/** Deletes a loan with its files, and returns the opening entry that it had */
export async function removeLoan(id: number, member: Member): Promise<Transaction | null> {
  const { opening, storagePaths } = await deleteLoan(id, member)
  await removeFiles(storagePaths)

  return opening
}

/** Saves a repayment, and tells the others who see the loan */
export async function recordRepayment(
  loanId: number,
  input: RepaymentInput,
  files: Upload[],
  member: Member
): Promise<void> {
  const alerts: Notification[] = []

  await saveWithAttachments(
    async (client) => {
      const entry = await addRepayment(loanId, input, member, { client })
      const alert = await saveRepaidAlert(entry, member, client)
      if (alert) alerts.push(alert)
      return entry
    },
    { add: files, removeIds: [] },
    member
  )
  // Only now, as a refused file takes back the repayment and the news of it
  await deliverAlerts(alerts)
}

export async function changeRepayment(
  id: number,
  input: RepaymentInput,
  files: AttachmentChanges,
  member: Member
): Promise<Transaction> {
  return saveWithAttachments(
    (client) => updateRepayment(id, input, member, { client }),
    files,
    member
  )
}

/** Deletes a repayment with its files */
export async function removeRepayment(id: number, member: Member): Promise<Transaction> {
  const entry = await deleteRepayment(id, member)
  await removeFiles(entry.attachments.map((file) => file.storagePath))

  return entry
}
