import User from '#models/user'
import Account from '#models/account'
import Category from '#models/category'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import { findBalance } from '#services/balances'
import { monthRange, previousDay, today } from '#services/dates'
import { formatTaka } from '#services/money'
import type { HouseholdRef, Member } from '#services/households'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'

/**
 * Reading entries for the list and the entry form. Entries are written only by
 * the ledger service.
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
  /** False when nothing has been entered yet, whatever the filters */
  hasAnyEntry: boolean
}

export async function listEntries(filters: EntryFilters): Promise<EntryList> {
  const summaryQuery = db
    .from('transactions')
    .select(
      db.raw('count(*) as total'),
      db.raw(`coalesce(sum(amount) filter (where type = 'income'), 0) as income`),
      db.raw(`coalesce(sum(amount) filter (where type = 'expense'), 0) as expense`)
    )
  applyFilters(summaryQuery, filters)
  const [{ total, income, expense }] = await summaryQuery

  const lastPage = Math.max(1, Math.ceil(total / PER_PAGE))
  const page = Math.min(filters.page, lastPage)

  const query = entriesQuery()
  applyFilters(query, filters)
  const entries = await query.offset((page - 1) * PER_PAGE).limit(PER_PAGE)

  const hasAnyEntry = total > 0 || (await db.from('transactions').select('id').first()) !== null

  return {
    entries,
    pagination: { page, lastPage, total },
    totals: { income, expense },
    hasAnyEntry,
  }
}

/** The newest entries, in the order of the list */
export function recentEntries(limit: number): Promise<Transaction[]> {
  return entriesQuery().limit(limit)
}

/** Entries with all that showing them needs, newest first */
export function entriesQuery() {
  return Transaction.query()
    .preload('fromAccount')
    .preload('toAccount')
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

/** An entry by id, or a "row not found" error, which is shown as a 404 */
export async function findEntryOrFail(id: number) {
  // An id that does not fit the column would be a database error instead
  const safeId = Number.isInteger(id) && id > 0 && id <= MAX_ID ? id : 0

  return Transaction.query().where('id', safeId).firstOrFail()
}

/** Everything the list can be filtered by, archived accounts and categories too */
export async function filterOptions({ householdId }: HouseholdRef) {
  const accounts = await Account.query().orderByRaw('lower(name), id')
  const categories = await Category.query()
    .where('householdId', householdId)
    .orderByRaw('lower(name), id')
  const people = await User.query().orderBy('id')

  return { accounts, categories, people }
}

export type EntryFormOptions = {
  /** Active accounts, by name */
  accounts: {
    id: number
    name: string
    type: Account['type']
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
  const accounts: (EntryFormOptions['accounts'][number] & { user_id: number })[] = await db
    .from('accounts')
    .select('id', 'name', 'type', 'user_id')
    .whereNull('archived_at')
    .orderByRaw('lower(name), id')
  const categories: EntryFormOptions['categories'] = await db
    .from('categories')
    .select('id', 'name', 'kind', 'parent_id as parentId')
    .where('household_id', householdId)
    .whereNull('archived_at')
    .orderByRaw('lower(name), id')
  const ownCash = accounts
    .filter((account) => account.type === 'cash' && account.user_id === userId)
    .map((account) => account.id)
  const now = today()

  return {
    accounts: accounts.map(({ id, name, type }) => ({ id, name, type })),
    categories,
    ownCashAccountId: ownCash.length ? Math.min(...ownCash) : null,
    today: now,
    yesterday: previousDay(now),
  }
}

/**
 * A warning for each of these accounts that is archived but no longer empty, as
 * happens when an old entry is changed or deleted. Such money is left out of
 * the totals.
 */
export async function archivedBalanceWarnings(accountIds: (number | null)[]): Promise<string[]> {
  const warnings: string[] = []

  for (const id of new Set(accountIds)) {
    if (id === null) continue

    const found = await findBalance(id)
    if (!found?.account.archivedAt || found.balance === 0) continue

    const { account, balance, card } = found
    const amount = `৳${formatTaka(Math.abs(balance))}`
    const holds = balance > 0 ? `holds ${amount}` : card ? `owes ${amount}` : `holds -${amount}`
    warnings.push(
      `"${account.name}" is archived but now ${holds}. Restore it to include it in your totals`
    )
  }

  return warnings
}
