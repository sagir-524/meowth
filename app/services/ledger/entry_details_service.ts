import Attachment from '#models/attachment'
import type Category from '#models/category'
import Loan from '#models/loan'
import type Transaction from '#models/transaction'
import User from '#models/user'
import { accountsNamed } from '#services/access/account_access_service'
import { onlyVisibleLoans } from '#services/access/visibility_service'
import { relateParents, withParents } from '#services/ledger/category_parents'
import { withFormer } from '#services/members/household_member_service'
import type { Member } from '#services/members/member'
import { byId, relate } from '#utils/relations'

export type KnownRows = {
  /** From "membersOf" */
  people?: User[]
  /** Every one of the household, archived ones too */
  categories?: Category[]
  /** Only those that the member can see */
  loans?: Loan[]
}

/**
 * Loads all that showing entries needs, for "TransactionTransformer" and
 * "changeableEntries", and gives the same entries back: both accounts with their owners,
 * the category with its parent, who recorded it, whom it was for, the loan and the files.
 * "loan" is null on an entry whose loan the member cannot see.
 *
 * One query for each table, however many entries there are, and none for what no entry
 * has. With "preload" it would be one for each relation, and most of those are accounts
 * and people, often the same ones.
 *
 * "known" is for a page that has read some of these already, and only the others are asked
 * for. With the members, those are people who have left.
 */
export async function loadDetails(
  member: Member,
  entries: Transaction[],
  known: KnownRows = {}
): Promise<Transaction[]> {
  if (entries.length === 0) return entries

  const accounts = await byId(
    entries.flatMap(({ fromAccountId, toAccountId }) => [fromAccountId, toAccountId]),
    (ids) => accountsNamed(member, ids)
  )
  // Old entries also name people who have left since
  const people = await byId(
    [
      ...entries.flatMap(({ createdBy, personalForId }) => [createdBy, personalForId]),
      ...[...accounts.values()].map(({ userId }) => userId),
    ],
    (ids) => withFormer(User.query().whereIn('users.id', ids), member),
    known.people
  )
  const categories = await byId(
    entries.map(({ categoryId }) => categoryId),
    withParents,
    known.categories
  )
  const loans = await byId(
    entries.map(({ loanId }) => loanId),
    (ids) => onlyVisibleLoans(Loan.query().whereIn('loans.id', ids), member),
    known.loans
  )
  const files = await Attachment.query()
    .whereIn(
      'transactionId',
      entries.map(({ id }) => id)
    )
    .orderBy('id')

  for (const account of accounts.values()) relate(account, 'user', people, account.userId)
  relateParents(categories)
  for (const entry of entries) {
    relate(entry, 'fromAccount', accounts, entry.fromAccountId)
    relate(entry, 'toAccount', accounts, entry.toAccountId)
    relate(entry, 'category', categories, entry.categoryId)
    relate(entry, 'creator', people, entry.createdBy)
    relate(entry, 'personalFor', people, entry.personalForId)
    relate(entry, 'loan', loans, entry.loanId)
    entry.$setRelated(
      'attachments',
      files.filter(({ transactionId }) => transactionId === entry.id)
    )
  }

  return entries
}
