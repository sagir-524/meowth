import db from '@adonisjs/lucid/services/db'
import { monthRange, previousMonth } from '#services/dates'
import type { CategoryKind } from '#services/categories'
import type { HouseholdRef, PersonRef } from '#services/households'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * Figures for the dashboard and the reports page. Only income and expense
 * entries count: transfers (card bill payments and cash withdrawals included)
 * and loans never do. Amounts are whole paisa, months are "YYYY-MM" text.
 *
 * Everything is limited to the entries of one household. What its members did
 * with the same accounts in another one is not in it. The exception is
 * "personalMonthTotals", which is about one person's accounts.
 */

export type MonthTotals = {
  month: string
  income: number
  expense: number
  /** Income minus expense: negative when more was spent than earned */
  net: number
}

export type TotalsChange = { income: Change; expense: Change; net: Change }

export type ReportCategory = {
  categoryId: number
  name: string
  /** Archived categories stay in reports, or the totals would not add up */
  archived: boolean
}

export type SubcategoryTotal = ReportCategory & { total: number }

export type CategoryTotal = ReportCategory & {
  /** "direct" plus every subcategory */
  total: number
  /** Entered on this category itself */
  direct: number
  /** Only those with entries that month, largest first */
  subcategories: SubcategoryTotal[]
}

export type CategoryTotals = {
  month: string
  kind: CategoryKind
  /** The sum of the categories */
  total: number
  /** Top-level categories with entries that month, largest first */
  categories: CategoryTotal[]
}

export type Change = {
  current: number
  previous: number
  /** Current minus previous. "previous" can be zero, so mind percentages. */
  change: number
}

export type SubcategoryChange = ReportCategory & Change

export type CategoryChange = ReportCategory &
  Change & {
    direct: Change
    subcategories: SubcategoryChange[]
  }

export type MonthComparison = Change & {
  month: string
  previousMonth: string
  kind: CategoryKind
  /**
   * Categories with entries in either month, largest current amount first.
   * Those with entries only in the previous month come last.
   */
  categories: CategoryChange[]
}

type ReadOptions = { client?: QueryClientContract }

export async function monthTotals(
  household: HouseholdRef,
  month: string,
  options: ReadOptions = {}
): Promise<MonthTotals> {
  const [totals] = await monthSeries(household, month, 1, options)

  return totals
}

/**
 * A month of a person's own accounts, archived ones too: the income that arrived
 * in them and the expenses paid from them, in all households, whoever recorded
 * them
 */
export async function personalMonthTotals(
  { id }: PersonRef,
  month: string,
  options: ReadOptions = {}
): Promise<MonthTotals> {
  const { start, end } = monthRange(month)

  const client = options.client ?? db.connection()
  const [{ income, expense }]: { income: number; expense: number }[] = await client
    .query()
    .from('transactions')
    .select(
      client.raw(`coalesce(sum(amount) filter (where type = 'income'), 0) as income`),
      client.raw(`coalesce(sum(amount) filter (where type = 'expense'), 0) as expense`)
    )
    .whereIn('type', ['income', 'expense'])
    // Income has only an account it arrived in, an expense only one it left
    .where((own) => own.where('from_owner_id', id).orWhere('to_owner_id', id))
    .whereBetween('date', [start, end])

  return { month, income, expense, net: income - expense }
}

/** The totals of one month beside those of another */
export function compareTotals(current: MonthTotals, previous: MonthTotals): TotalsChange {
  return {
    income: changeOf(current.income, previous.income),
    expense: changeOf(current.expense, previous.expense),
    net: changeOf(current.net, previous.net),
  }
}

/**
 * The totals of "count" months in a row that end with "month", oldest first.
 * A month without entries has zeros.
 */
export async function monthSeries(
  { householdId }: HouseholdRef,
  month: string,
  count: number,
  options: ReadOptions = {}
): Promise<MonthTotals[]> {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`${count} is not a number of months`)
  }

  const { end } = monthRange(month)
  const months = [month]
  while (months.length < count) months.unshift(previousMonth(months[0]))

  const client = options.client ?? db.connection()
  const rows: { month: string; income: number; expense: number }[] = await client
    .query()
    .from('transactions')
    .where('household_id', householdId)
    .select(
      client.raw(`to_char(date, 'YYYY-MM') as month`),
      client.raw(`coalesce(sum(amount) filter (where type = 'income'), 0) as income`),
      client.raw(`coalesce(sum(amount) filter (where type = 'expense'), 0) as expense`)
    )
    .whereIn('type', ['income', 'expense'])
    .whereBetween('date', [monthRange(months[0]).start, end])
    .groupByRaw('1')

  return months.map((each) => {
    const { income = 0, expense = 0 } = rows.find((row) => row.month === each) ?? {}

    return { month: each, income, expense, net: income - expense }
  })
}

/** What was spent or earned in a month, by category, rolled up to parents */
export async function categoryTotals(
  household: HouseholdRef,
  month: string,
  kind: CategoryKind,
  options: ReadOptions = {}
): Promise<CategoryTotals> {
  const comparison = await compareMonths(household, month, kind, options)
  // Amounts are above zero, so zero means no entries
  const categories = comparison.categories
    .filter((category) => category.current > 0)
    .map(({ categoryId, name, archived, current, direct, subcategories }) => ({
      categoryId,
      name,
      archived,
      total: current,
      direct: direct.current,
      subcategories: subcategories
        .filter((child) => child.current > 0)
        .map((child) => ({
          categoryId: child.categoryId,
          name: child.name,
          archived: child.archived,
          total: child.current,
        })),
    }))

  return { month, kind, total: comparison.current, categories }
}

type CategorySums = {
  id: number
  name: string
  archived: boolean
  parentId: number | null
  parentName: string | null
  parentArchived: boolean
  current: number
  previous: number
}

/** A month beside the one before it, by category, rolled up to parents */
export async function compareMonths(
  { householdId }: HouseholdRef,
  month: string,
  kind: CategoryKind,
  options: ReadOptions = {}
): Promise<MonthComparison> {
  const before = previousMonth(month)
  const { start, end } = monthRange(month)

  const client = options.client ?? db.connection()
  const rows: CategorySums[] = await client
    .query()
    .from('transactions')
    .join('categories', 'categories.id', 'transactions.category_id')
    .leftJoin('categories as parent', 'parent.id', 'categories.parent_id')
    .select(
      'categories.id',
      'categories.name',
      'parent.id as parentId',
      'parent.name as parentName',
      client.raw('categories.archived_at is not null as archived'),
      client.raw('parent.archived_at is not null as "parentArchived"'),
      client.raw('coalesce(sum(amount) filter (where date >= ?), 0) as current', [start]),
      client.raw('coalesce(sum(amount) filter (where date < ?), 0) as previous', [start])
    )
    .where('transactions.household_id', householdId)
    .where('transactions.type', kind)
    .whereBetween('date', [monthRange(before).start, end])
    .groupBy('categories.id', 'parent.id')

  const tops = new Map<number, CategoryChange>()
  for (const row of rows) {
    const topId = row.parentId ?? row.id
    let top = tops.get(topId)
    if (!top) {
      top = {
        categoryId: topId,
        name: row.parentId === null ? row.name : row.parentName!,
        archived: row.parentId === null ? row.archived : row.parentArchived,
        ...changeOf(0, 0),
        direct: changeOf(0, 0),
        subcategories: [],
      }
      tops.set(topId, top)
    }

    Object.assign(top, changeOf(top.current + row.current, top.previous + row.previous))
    if (row.parentId === null) {
      top.direct = changeOf(row.current, row.previous)
    } else {
      top.subcategories.push({
        categoryId: row.id,
        name: row.name,
        archived: row.archived,
        ...changeOf(row.current, row.previous),
      })
    }
  }

  const categories = [...tops.values()].sort(largestFirst)
  for (const category of categories) category.subcategories.sort(largestFirst)

  const current = categories.reduce((sum, category) => sum + category.current, 0)
  const previous = categories.reduce((sum, category) => sum + category.previous, 0)

  return { month, previousMonth: before, kind, ...changeOf(current, previous), categories }
}

function changeOf(current: number, previous: number): Change {
  return { current, previous, change: current - previous }
}

function largestFirst(a: SubcategoryChange, b: SubcategoryChange) {
  return b.current - a.current || a.name.localeCompare(b.name, 'en') || a.categoryId - b.categoryId
}
