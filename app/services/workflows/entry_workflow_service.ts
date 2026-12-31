import { removeFiles } from '#services/attachments/attachment_service'
import { deleteEntry } from '#services/ledger/ledger_service'
import { deleteLostRepayment } from '#services/loans/loan_service'
import { costPaidBy } from '#services/ledger/scheduled_payment_service'
import type Transaction from '#models/transaction'
import type { Member } from '#services/members/member'

/**
 * What the screens do with an entry in several steps. Each step has its rules in a
 * service of its own; this one only puts them in order.
 */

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
