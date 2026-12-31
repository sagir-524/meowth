import { accountsOf } from '#services/access/account_access_service'
import { removeFiles } from '#services/attachments/attachment_service'
import { deleteEntry } from '#services/ledger/ledger_service'
import { archivedBalanceWarnings } from '#services/ledger/transaction_service'
import { deleteLostRepayment } from '#services/loans/loan_service'
import { costPaidBy } from '#services/planning/scheduled_payment_service'
import type Transaction from '#models/transaction'
import type { Member } from '#services/households/member'
import type { Session } from '@adonisjs/session'

/**
 * What the screens do with an entry in several steps. Each step has its rules in a
 * service of its own; this one only puts them in order.
 */

type Entry = Pick<Transaction, 'fromAccountId' | 'toAccountId'>

/**
 * Deletes an entry of the list with its files, which go only after the commit. A
 * repayment is refused there unless nobody can see its loan any more. The result also
 * has the name of the scheduled cost that is due again, if the entry had paid one.
 */
export async function removeEntry(
  { id, loanPart }: Pick<Transaction, 'id' | 'loanPart'>,
  member: Member
): Promise<{ entry: Transaction; dueAgain: string | null }> {
  // Asked first, as deleting the entry removes the link
  const dueAgain = await costPaidBy(member, id)
  const entry =
    loanPart === 'repayment' ? await deleteLostRepayment(id, member) : await deleteEntry(id, member)
  await removeFiles(entry.attachments.map((file) => file.storagePath))

  return { entry, dueAgain }
}

/**
 * Shows a toast if one of these entries, as they were and as they are, left money on an
 * archived account
 */
export async function warnOfArchived(
  session: Session,
  member: Member,
  entries: (Entry | null | undefined)[]
): Promise<void> {
  const accountIds = entries.flatMap((entry) => (entry ? accountsOf(entry) : []))
  const warnings = await archivedBalanceWarnings(member, accountIds)
  if (warnings.length) session.flash('warning', warnings.join('. '))
}
