import Account from '#models/account'
import Category from '#models/category'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import { viewableAccountIds } from '#services/account_access'
import { findBalance } from '#services/balances'
import { monthRange, previousDay, today } from '#services/dates'
import { memberIds, membersOf } from '#services/household_members'
import { formatTaka } from '#services/money'
import type { HouseholdRef, Member } from '#services/households'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'

/**
 * Reading entries for the list and the entry form, always those of one household.
 * Entries are written only by the ledger service.
 */

export const PER_PAGE = 30

const MAX_ID = 2_147_483_647

export type EntryFilters = {
  /** YYYY-MM, or null for all time */
  month: string | null
  type: 'income' | 'expense' | 'transfer' | null
  /** Money leaving or arriving */
  accountId: number | null
  /** A parent includes its subcategories */
  categoryId: number | null
  /** Who entered it */
  personId: number | null
  /** Text in the note */
  search: string | null
  page: number
}

export type EntryList = {
  entries: Transaction[]
  /** "page" is never past "lastPage" */
  pagination: { page: number; lastPage: number; total: number }
  /** Paisa, over every page. Transfers and loans never count. */
  totals: { income: number; expense: number }
  /** False when nothing has been entered in the household yet, whatever the filters */
  hasAnyEntry: boolean
}

export async function listEntries(
  household: HouseholdRef,
  filters: EntryFilters
): Promise<EntryList> {
  const { householdId } = household
  const summaryQuery = db
    .from('transactions')
    .where('household_id', householdId)
    .select(
      db.raw('count(*) as total'),
      db.raw(`coalesce(sum(amount) filter (where type = 'income'), 0) as income`),
      db.raw(`coalesce(sum(amount) filter (where type = 'expense'), 0) as expense`)
    )
  applyFilters(summaryQuery, filters)
  const [{ total, income, expense }] = await summaryQuery

  const lastPage = Math.max(1, Math.ceil(total / PER_PAGE))
  const page = Math.min(filters.page, lastPage)

  const query = entriesQuery(household)
  applyFilters(query, filters)
  const entries = await query.offset((page - 1) * PER_PAGE).limit(PER_PAGE)

  const hasAnyEntry =
    total > 0 ||
    (await db.from('transactions').where('household_id', householdId).select('id').first()) !== null

  return {
    entries,
    pagination: { page, lastPage, total },
    totals: { income, expense },
    hasAnyEntry,
  }
}

/** The newest entries, in the order of the list */
export function recentEntries(household: HouseholdRef, limit: number): Promise<Transaction[]> {
  return entriesQuery(household).limit(limit)
}

/** A household's entries with all that showing them needs, newest first */
export function entriesQuery({ householdId }: HouseholdRef) {
  return Transaction.query()
    .where('householdId', householdId)
    .preload('fromAccount', (account) => account.preload('user'))
    .preload('toAccount', (account) => account.preload('user'))
    .preload('category', (category) => category.preload('parent'))
    .preload('creator')
    .preload('loan')
    .preload('attachments', (attachments) => attachments.orderBy('id'))
    .orderBy('date', 'desc')
    .orderBy('id', 'desc')
}

function applyFilters(
  query: DatabaseQueryBuilderContract | ModelQueryBuilderContract<typeof Transaction>,
  { month, type, accountId, categoryId, personId, search }: EntryFilters
) {
  // Both builders take these calls, but their types do not combine
  const builder = query as DatabaseQueryBuilderContract

  if (month) {
    const { start, end } = monthRange(month)
    builder.whereBetween('date', [start, end])
  }
  if (type) builder.where('type', type)
  if (accountId) {
    builder.where((either) =>
      either.where('from_account_id', accountId).orWhere('to_account_id', accountId)
    )
  }
  if (categoryId) {
    builder.whereIn(
      'category_id',
      db.from('categories').select('id').where('id', categoryId).orWhere('parent_id', categoryId)
    )
  }
  if (personId) builder.where('created_by', personId)
  // "%", "_" and the escape character itself are searched for as typed
  if (search) builder.whereILike('note', `%${search.replace(/[\\%_]/g, '\\$&')}%`)
}

/** An entry of the household, or a "row not found" error, which is shown as a 404 */
export async function findEntryOrFail({ householdId }: HouseholdRef, id: number) {
  // An id that does not fit the column would be a database error instead
  const safeId = Number.isInteger(id) && id > 0 && id <= MAX_ID ? id : 0

  return Transaction.query().where({ id: safeId, householdId }).firstOrFail()
}

/** Everything the list can be filtered by, archived accounts and categories too */
export async function filterOptions(household: HouseholdRef) {
  const accounts = await Account.query()
    .whereIn('userId', memberIds(household))
    .preload('user')
    .orderByRaw('lower(name), id')
  const categories = await Category.query()
    .where('householdId', household.householdId)
    .orderByRaw('lower(name), id')
  const people = await membersOf(household)

  return { accounts, categories, people }
}

export type EntryFormOptions = {
  /** Active accounts of the household's members, by name */
  accounts: {
    id: number
    name: string
    type: Account['type']
    /** Two people can use the same name, so the owner is shown beside it */
    userId: number
    owner: string
  }[]
  /** Active categories, by name */
  categories: {
    id: number
    name: string
    kind: Category['kind']
    parentId: number | null
  }[]
  /** The signed-in person's active cash account, the oldest if they have several */
  ownCashAccountId: number | null
  today: string
  yesterday: string
}

/**
 * What the entry form offers. It is sent with every page, so it takes two light
 * queries and reads no balances.
 */
export async function entryFormOptions({
  id: userId,
  householdId,
}: Member): Promise<EntryFormOptions> {
  const accounts: EntryFormOptions['accounts'] = await db
    .from('accounts')
    .join('household_members', 'household_members.user_id', 'accounts.user_id')
    .join('users', 'users.id', 'accounts.user_id')
    .where('household_members.household_id', householdId)
    .whereNull('accounts.archived_at')
    .select('accounts.id', 'accounts.name', 'accounts.type', 'accounts.user_id as userId')
    // As "displayName" of the user model
    .select(db.raw(`coalesce(nullif(users.full_name, ''), users.email) as owner`))
    .orderByRaw('lower(accounts.name), accounts.id')
  const categories: EntryFormOptions['categories'] = await db
    .from('categories')
    .select('id', 'name', 'kind', 'parent_id as parentId')
    .where('household_id', householdId)
    .whereNull('archived_at')
    .orderByRaw('lower(name), id')
  const ownCash = accounts
    .filter((account) => account.type === 'cash' && account.userId === userId)
    .map((account) => account.id)
  const now = today()

  return {
    accounts,
    categories,
    ownCashAccountId: ownCash.length ? Math.min(...ownCash) : null,
    today: now,
    yesterday: previousDay(now),
  }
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
    const amount = `৳${formatTaka(Math.abs(balance))}`
    const holds = balance > 0 ? `holds ${amount}` : card ? `owes ${amount}` : `holds -${amount}`
    const whose = owner.id === member.id ? '' : ` (${owner.displayName})`
    warnings.push(
      `"${account.name}"${whose} is archived but now ${holds}. Restore it to include it in your totals`
    )
  }

  return warnings
}
