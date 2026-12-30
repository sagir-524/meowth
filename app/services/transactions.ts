import Account from '#models/account'
import User from '#models/user'
import Category from '#models/category'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import {
  accessTo,
  accountsToChoose,
  onlyVisibleEntries,
  onlyVisibleLoans,
  viewableAccountIds,
} from '#services/account_access'
import { findBalance } from '#services/balances'
import { monthRange, previousDay, today, type Period } from '#services/dates'
import { memberIds, membersOf, withFormer } from '#services/household_members'
import { formatTaka } from '#services/money'
import type { HouseholdRef, Member } from '#services/households'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'

/**
 * Reading entries for the list and the entry form, always those of one household
 * that the member can see (see app/services/account_access.ts). To them, there are
 * no others: no list, count, total or page number tells of one. The exception is
 * "OtherEntry". Entries are written only by the ledger service.
 */

export const PER_PAGE = 30

const MAX_ID = 2_147_483_647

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

export async function listEntries(member: Member, filters: EntryFilters): Promise<EntryList> {
  const summaryQuery = onlyVisibleEntries(db.from('transactions'), member).select(
    db.raw('count(*) as total'),
    db.raw(`coalesce(sum(amount) filter (where type = 'income'), 0) as income`),
    db.raw(`coalesce(sum(amount) filter (where type = 'expense'), 0) as expense`)
  )
  applyFilters(summaryQuery, filters, member)
  const [{ total: ofHousehold, income, expense }] = await summaryQuery
  const others = await hasOtherEntries(member, filters)
  const [{ total: ofOthers }]: { total: number }[] = others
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
  const entries = limit > 0 ? await query.offset(offset).limit(limit) : []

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
 * Whether the list also shows the entries of other households on the account of the
 * filter. Only on one that the member can view. Any other filter but the dates
 * leaves them out, as what it finds would tell more about them.
 */
async function hasOtherEntries(member: Member, filters: EntryFilters) {
  const { accountId, type, categoryId, personId, forWhom, search } = filters
  if (!accountId || type || categoryId || personId || forWhom || search) return false
  const access = await accessTo(member, [accountId])

  return access.get(accountId)?.view ?? false
}

function otherEntriesQuery(member: Member, { month, period, accountId }: EntryFilters) {
  const query = db.from('transactions').whereNot('transactions.household_id', member.householdId)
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
export function recentEntries(member: Member, limit: number): Promise<Transaction[]> {
  return entriesQuery(member).limit(limit)
}

/** The entries that the member can see, with all that showing them needs, newest first */
export function entriesQuery(member: Member) {
  return onlyVisibleEntries(entriesWithDetails(member), member)
}

/**
 * All entries of the household, for one who may see them for another reason: the
 * loan they belong to. "loan" is null on an entry whose loan the member cannot see.
 */
export function entriesWithDetails(member: Member) {
  // Old entries also name people who have left since
  const named = (people: Parameters<typeof withFormer>[0]) => void withFormer(people, member)

  return Transaction.query()
    .where('householdId', member.householdId)
    .preload('fromAccount', (account) => account.preload('user', named))
    .preload('toAccount', (account) => account.preload('user', named))
    .preload('category', (category) => category.preload('parent'))
    .preload('creator', named)
    .preload('personalFor', named)
    .preload('loan', (loan) => onlyVisibleLoans(loan, member))
    .preload('attachments', (attachments) => attachments.orderBy('id'))
    .orderBy('date', 'desc')
    .orderBy('id', 'desc')
}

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
  household: HouseholdRef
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
      // That of a former member finds nothing, like one that does not exist
      .whereExists(
        db.from('accounts').where('id', accountId).whereIn('user_id', memberIds(household))
      )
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
  // An id that does not fit the column would be a database error instead
  const safeId = Number.isInteger(id) && id > 0 && id <= MAX_ID ? id : 0

  return onlyVisibleEntries(Transaction.query(), member).where('id', safeId).firstOrFail()
}

/**
 * Whom the list is filtered by although they have left, so that the filter can name
 * them: they are not among the choices. Only for someone that an entry of the list
 * can name anyway, so that an id in the address tells nothing more.
 */
export async function formerChosen(member: Member, { personId, forWhom }: EntryFilters) {
  const find = async (column: 'created_by' | 'personal_for_id', id: number | null) => {
    if (!id) return null
    const person = await User.query()
      .where('id', id)
      .whereIn(
        'id',
        db
          .from('household_members')
          .select('user_id')
          .where('household_id', member.householdId)
          .whereNotNull('left_at')
      )
      .whereIn('id', onlyVisibleEntries(db.from('transactions'), member).select(column))
      .first()

    return person && { id: person.id, name: person.displayName }
  }

  return {
    person: await find('created_by', personId),
    for: await find('personal_for_id', typeof forWhom === 'number' ? forWhom : null),
  }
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
    /** Whether the person can add expenses to it, which others' accounts need leave for */
    canSpend: boolean
  }[]
  /** Active categories, by name */
  categories: {
    id: number
    name: string
    kind: Category['kind']
    parentId: number | null
  }[]
  /** The members of the household, the signed-in person first, the others by name */
  people: { id: number; name: string }[]
  /** The signed-in person's active cash account, the oldest if they have several */
  ownCashAccountId: number | null
  today: string
  yesterday: string
}

/**
 * What the entry form offers. It is sent with every page, so it takes three light
 * queries and reads no balances.
 */
export async function entryFormOptions(member: Member): Promise<EntryFormOptions> {
  const { id: userId, householdId } = member
  const accounts: EntryFormOptions['accounts'] = await accountsToChoose(member)
    .join('users', 'users.id', 'accounts.user_id')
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
  // As "displayName" of the user model
  const name = `coalesce(nullif(full_name, ''), email)`
  const people: EntryFormOptions['people'] = await db
    .from('users')
    .whereIn('id', memberIds(member))
    .select('id', db.raw(`${name} as name`))
    .orderByRaw(`id = ? desc, lower(${name}), id`, [userId])
  const ownCash = accounts
    .filter((account) => account.type === 'cash' && account.userId === userId)
    .map((account) => account.id)
  const now = today()

  return {
    accounts,
    categories,
    people,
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
