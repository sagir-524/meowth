import Attachment from '#models/attachment'
import Category from '#models/category'
import Loan from '#models/loan'
import type Transaction from '#models/transaction'
import User from '#models/user'
import { accountsNamed } from '#services/access/account_access_service'
import { onlyVisibleLoans } from '#services/access/visibility_service'
import { withFormer } from '#services/members/household_member_service'
import type { Member } from '#services/members/member'
import type { LucidRow } from '@adonisjs/lucid/types/model'

/**
 * Loads all that showing entries needs, for "TransactionTransformer" and
 * "changeableEntries", and gives the same entries back: both accounts with their owners,
 * the category with its parent, who recorded it, whom it was for, the loan and the files.
 * "loan" is null on an entry whose loan the member cannot see.
 *
 * One query for each table, however many entries there are, and none for what no entry
 * has. With "preload" it would be one for each relation, and most of those are accounts
 * and people, often the same ones.
 */
export async function loadDetails(member: Member, entries: Transaction[]): Promise<Transaction[]> {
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
    (ids) => withFormer(User.query().whereIn('users.id', ids), member)
  )
  const categories = await byId(
    entries.map(({ categoryId }) => categoryId),
    (ids) =>
      Category.query()
        .whereIn('id', ids)
        .orWhereIn('id', Category.query().whereIn('id', ids).select('parentId'))
  )
  const loans = await byId(
    entries.map(({ loanId }) => loanId),
    (ids) => onlyVisibleLoans(Loan.query().whereIn('loans.id', ids), member)
  )
  const files = await Attachment.query()
    .whereIn(
      'transactionId',
      entries.map(({ id }) => id)
    )
    .orderBy('id')

  for (const account of accounts.values()) relate(account, 'user', people, account.userId)
  for (const category of categories.values()) {
    relate(category, 'parent', categories, category.parentId)
  }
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

/**
 * The rows with these ids, each asked for once. No query if there are none. An entry that
 * was just saved has undefined for what it was not given.
 */
async function byId<Row extends { id: number }>(
  ids: (number | null | undefined)[],
  find: (ids: number[]) => PromiseLike<Row[]>
): Promise<Map<number, Row>> {
  const wanted = [...new Set(ids.flatMap((id) => id ?? []))]
  const rows = wanted.length ? await find(wanted) : []

  return new Map(rows.map((row) => [row.id, row]))
}

/** Sets a relation as "preload" does, null if there is no such row */
function relate<Row extends LucidRow>(
  row: LucidRow,
  relation: string,
  rows: Map<number, Row>,
  id: number | null
) {
  row.$setRelated(relation as never, ((id && rows.get(id)) || null) as never)
}
