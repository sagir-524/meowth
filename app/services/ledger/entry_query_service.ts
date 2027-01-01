import Account from '#models/account'
import type Loan from '#models/loan'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import {
  accountsOf,
  knownAccountIds,
  viewableAccountIds,
} from '#services/access/account_access_service'
import { onlyVisibleEntries } from '#services/access/visibility_service'
import { loadDetails, type KnownRows } from '#services/ledger/entry_details_service'
import { findBalance } from '#services/accounts/balance_service'
import { monthRange, type Period } from '#utils/dates'
import { formatWithSign } from '#shared/money'
import type { Member } from '#services/members/member'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import { safeId } from '#utils/ids'

/**
 * Reading entries, for the list and wherever else they are shown, always those of one
 * household that the member can see (see app/services/access/visibility_service.ts). To
 * them, there are no others: no list, count, total or page number tells of one. The
 * exception is "OtherEntry". Entries are written only by the ledger service.
 */

export const PER_PAGE = 30

export type EntryFilters = {
  /** YYYY-MM, or null for all time or a period */
  month: string | null
  /** Any first and last day, in place of a month */
  period: Period | null
  type: 'income' | 'expense' | 'transfer' | null
  /** Money leaving or arriving */
  accountId: number | null
  /** A parent includes its subcategories */
  categoryId: number | null
  /** Who entered it */
  personId: number | null
  /**
   * Whom an expense was for: a household cost, any personal one, or the personal
   * costs of the person with this id. It leaves out all but expenses.
   */
  forWhom: 'household' | 'personal' | number | null
  /** Text in the note */
  search: string | null
  page: number
}

/**
 * An entry of another household on an account that the member can view. It is part
 * of the balance they see, so they see that much of it and nothing else: not what
 * kind it is, whose, or what for.
 */
export type OtherEntry = {
  date: string
  /** To the account, or from it */
  direction: 'in' | 'out'
  amount: number
  /** The name of that household, or null unless the member belongs to it too, and still does */
  household: string | null
}

export type EntryList = {
  entries: Transaction[]
  /** Those of the same page. Within a day they come after "entries". */
  otherEntries: OtherEntry[]
  /** Of both together. "page" is never past "lastPage" */
  pagination: { page: number; lastPage: number; total: number }
  /** Paisa, over every page. Transfers, loans and other households never count. */
  totals: { income: number; expense: number }
  /** False when the member can see no entry of the household, whatever the filters */
  hasAnyEntry: boolean
}

/** "known" is what the page has read for its filters, see "loadDetails" */
export async function listEntries(
  member: Member,
  filters: EntryFilters,
  known?: KnownRows
): Promise<EntryList> {
  const summaryQuery = onlyVisibleEntries(db.from('transactions'), member).select(
    db.raw('count(*) as total'),
    db.raw(`coalesce(sum(amount) filter (where type = 'income'), 0) as income`),
    db.raw(`coalesce(sum(amount) filter (where type = 'expense'), 0) as expense`)
  )
  applyFilters(summaryQuery, filters, member)
  const [{ total: ofHousehold, income, expense }] = await summaryQuery
  const [{ total: ofOthers }]: { total: number }[] = canHaveOthers(filters)
    ? await otherEntriesQuery(member, filters).count('* as total')
    : [{ total: 0 }]

  const total = ofHousehold + ofOthers
  const lastPage = Math.max(1, Math.ceil(total / PER_PAGE))
  const page = Math.min(filters.page, lastPage)
  const start = (page - 1) * PER_PAGE

  const { otherEntries, offset, limit } =
    ofOthers > 0
      ? await otherEntriesOf(member, filters, start)
      : { otherEntries: [], offset: start, limit: PER_PAGE }
  const query = entriesQuery(member)
  applyFilters(query, filters, member)
  const entries =
    limit > 0 ? await loadDetails(member, await query.offset(offset).limit(limit), known) : []

  const hasAnyEntry =
    ofHousehold > 0 ||
    (await onlyVisibleEntries(db.from('transactions'), member).select('id').first()) !== null

  return {
    entries,
    otherEntries,
    pagination: { page, lastPage, total },
    totals: { income, expense },
    hasAnyEntry,
  }
}

/**
 * Whether the list can also show the entries of other households, on the account of the
 * filter. Any other filter but the dates leaves them out, as what it finds would tell more
 * about them.
 */
function canHaveOthers(filters: EntryFilters) {
  const { accountId, type, categoryId, personId, forWhom, search } = filters
  return Boolean(accountId) && !(type || categoryId || personId || forWhom || search)
}

/** Those on the account of the filter, which finds none unless the member can view it */
function otherEntriesQuery(member: Member, { month, period, accountId }: EntryFilters) {
  const query = db
    .from('transactions')
    .whereNot('transactions.household_id', member.householdId)
    .whereExists(viewableAccountIds(member).where('accounts.id', accountId!))
  applyFilters(query, { ...NO_FILTERS, month, period, accountId }, member)

  return query
}

/**
 * The entries of other households on the page that begins at "start", and which of the
 * household's own share it. Both lists are in the order of their days, and within a day
 * the own ones come first. So both are read up to the end of the page, the own ones
 * only by their dates.
 */
async function otherEntriesOf(member: Member, filters: EntryFilters, start: number) {
  const end = start + PER_PAGE
  const ownQuery = onlyVisibleEntries(db.from('transactions'), member)
  applyFilters(ownQuery, filters, member)
  const own: { date: string }[] = await ownQuery.select('date').orderBy('date', 'desc').limit(end)
  // Nothing else may ever be selected here, or all of it is sent
  const others: OtherEntry[] = await otherEntriesQuery(member, filters)
    .leftJoin('household_members as mine', (join) =>
      join
        .on('mine.household_id', 'transactions.household_id')
        .andOnVal('mine.user_id', member.id)
        .andOnNull('mine.left_at')
    )
    .leftJoin('households', 'households.id', 'mine.household_id')
    .select('transactions.date', 'transactions.amount', 'households.name as household')
    .select(
      db.raw(`case when to_account_id = ? then 'in' else 'out' end as direction`, [
        filters.accountId!,
      ])
    )
    .orderBy('transactions.date', 'desc')
    .orderBy('transactions.id', 'desc')
    .limit(end)

  // "sort" is stable, so within a day the own ones stay first
  const both = [
    ...own.map(({ date }) => ({ date, other: null })),
    ...others.map((other) => ({ date: other.date, other })),
  ].sort((a, b) => b.date.localeCompare(a.date))
  const isOwn = ({ other }: { other: OtherEntry | null }) => other === null

  return {
    otherEntries: both.slice(start, end).flatMap(({ other }) => other ?? []),
    offset: both.slice(0, start).filter(isOwn).length,
    limit: both.slice(start, end).filter(isOwn).length,
  }
}

/** The newest entries that the member can see, in the order of the list */
export async function recentEntries(member: Member, limit: number): Promise<Transaction[]> {
  return loadDetails(member, await entriesQuery(member).limit(limit))
}

/** The entries that the member can see, newest first. Showing them needs "loadDetails". */
export function entriesQuery(member: Member) {
  return onlyVisibleEntries(newestFirst(Transaction.query()), member)
}

/**
 * All entries of a loan, for one who can see it, also those that are not in their list of
 * entries, with what showing them needs
 */
export async function entriesOfLoan(member: Member, loan: Loan): Promise<Transaction[]> {
  const ofLoan = { householdId: member.householdId, loanId: loan.id }
  const entries = await newestFirst(Transaction.query().where(ofLoan))

  return loadDetails(member, entries, { loans: [loan] })
}

const newestFirst = (entries: ModelQueryBuilderContract<typeof Transaction>) =>
  entries.orderBy('date', 'desc').orderBy('id', 'desc')

/** Every entry of the household, on the first page */
const NO_FILTERS: EntryFilters = {
  month: null,
  period: null,
  type: null,
  accountId: null,
  categoryId: null,
  personId: null,
  forWhom: null,
  search: null,
  page: 1,
}

function applyFilters(
  query: DatabaseQueryBuilderContract | ModelQueryBuilderContract<typeof Transaction>,
  { month, period, type, accountId, categoryId, personId, forWhom, search }: EntryFilters,
  member: Member
) {
  // Both builders take these calls, but their types do not combine
  const builder = query as DatabaseQueryBuilderContract

  const dates = period ?? (month ? monthRange(month) : null)
  if (dates) builder.whereBetween('date', [dates.start, dates.end])
  if (type) builder.where('type', type)
  if (accountId) {
    builder
      .where((either) =>
        either.where('from_account_id', accountId).orWhere('to_account_id', accountId)
      )
      // That of a former member, or a private one, finds nothing, like one that does not exist
      .whereExists(knownAccountIds(member).where('accounts.id', accountId))
  }
  if (categoryId) {
    builder.whereIn(
      'category_id',
      db.from('categories').select('id').where('id', categoryId).orWhere('parent_id', categoryId)
    )
  }
  if (personId) builder.where('created_by', personId)
  if (forWhom) {
    builder.where('type', 'expense')
    if (forWhom === 'household') builder.whereNull('personal_for_id')
    else if (forWhom === 'personal') builder.whereNotNull('personal_for_id')
    else builder.where('personal_for_id', forWhom)
  }
  // "%", "_" and the escape character itself are searched for as typed
  if (search) builder.whereILike('note', `%${search.replace(/[\\%_]/g, '\\$&')}%`)
}

/**
 * An entry of the household that the member can see, or a "row not found" error, which
 * is shown as a 404
 */
export async function findEntryOrFail(member: Member, id: number) {
  return onlyVisibleEntries(Transaction.query(), member).where('id', safeId(id)).firstOrFail()
}

/**
 * A warning for each of these accounts that is archived but no longer empty, as
 * happens when an old entry is changed or deleted. Such money is left out of
 * the totals. Accounts whose balance the member cannot see are passed over, as
 * even a warning without the amount would say something about it.
 */
export async function archivedBalanceWarnings(
  member: Member,
  accountIds: (number | null)[]
): Promise<string[]> {
  const ids = [...new Set(accountIds)].filter((id) => id !== null)
  const archived = await Account.query()
    .whereIn('id', ids)
    .whereIn('id', viewableAccountIds(member))
    .whereNotNull('archivedAt')
    .preload('user')
  const warnings: string[] = []

  for (const id of ids) {
    const owner = archived.find((account) => account.id === id)?.user
    const found = owner && (await findBalance(id))
    if (!found || found.balance === 0) continue

    const { account, balance, card } = found
    const amount = formatWithSign(Math.abs(balance))
    const holds = balance > 0 ? `holds ${amount}` : card ? `owes ${amount}` : `holds -${amount}`
    const whose = owner.id === member.id ? '' : ` (${owner.displayName})`
    warnings.push(
      `"${account.name}"${whose} is archived but now ${holds}. Restore it to include it in your totals`
    )
  }

  return warnings
}

/**
 * The words for a toast if one of these entries, as they were and as they are, left money
 * on an archived account, or null
 */
export async function archivedWarning(
  member: Member,
  entries: (Pick<Transaction, 'fromAccountId' | 'toAccountId'> | null | undefined)[]
): Promise<string | null> {
  const accountIds = entries.flatMap((entry) => (entry ? accountsOf(entry) : []))
  const warnings = await archivedBalanceWarnings(member, accountIds)
  return warnings.length ? warnings.join('. ') : null
}
