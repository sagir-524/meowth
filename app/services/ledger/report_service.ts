import db from '@adonisjs/lucid/services/db'
import { viewableAccountIds } from '#services/access/account_access_service'
import { onlyVisibleEntries } from '#services/access/visibility_service'
import { monthRange, previousMonth, type Period } from '#utils/dates'
import { displayNameSql } from '#models/user'
import type { CategoryKind } from '#models/category'
import type { HouseholdRef, Member, PersonRef } from '#services/members/member'
import type { ReadOptions } from '#utils/in_transaction'

/**
 * Figures for the dashboard and the reports page. Only income and expense
 * entries count: transfers (card bill payments and cash withdrawals included)
 * and loans never do. Amounts are whole paisa, months are "YYYY-MM" text. Those of a
 * month and of any other period come from the same queries.
 *
 * Everything is limited to the entries of one household. What its members did
 * with the same accounts in another one is not in it. The exception is
 * "personalMonthTotals", which is about one person's accounts.
 *
 * Spending is all of the household's. Income is what the member can see of it, so
 * that each figure equals the list it links to. Net is about the accounts whose
 * balance they see, for both, so it can differ from income minus spending. Screens
 * say so when "hasHiddenAccounts" is true (app/services/access/account_access_service.ts).
 */

export type Totals = {
  /** That the member can see */
  income: number
  /** Everyone's */
  expense: number
  /**
   * Income minus expense on the accounts the member can view: negative when more was
   * spent than earned there
   */
  net: number
}

export type MonthTotals = Totals & { month: string }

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

export type PeriodComparison = Change & {
  kind: CategoryKind
  /**
   * Categories with entries in either period, largest current amount first.
   * Those with entries only in the previous period come last.
   */
  categories: CategoryChange[]
}

export type MonthComparison = PeriodComparison & { month: string; previousMonth: string }

export type ContributionSums = {
  /** Household costs paid from their accounts */
  household: number
  /** Personal costs paid from their accounts, whoever they were for */
  personal: number
  /** Both */
  total: number
  /** Personal costs that were for them, whoever paid */
  spentOnThem: number
}

export type Contribution = ContributionSums & {
  /** "former" is someone who has left the household */
  person: { id: number; name: string; former: boolean }
}

export type PeriodContributions = {
  /**
   * Every member of the household, also those with nothing, by name. Former members are
   * in it only if they paid something in that time, or something was paid for them.
   */
  members: Contribution[]
  /** "total" is all spending, and "spentOnThem" equals "personal" */
  totals: ContributionSums
}

export type Contributions = PeriodContributions & { month: string }

export async function monthTotals(
  member: Member,
  month: string,
  options: ReadOptions = {}
): Promise<MonthTotals> {
  const [totals] = await monthSeries(member, month, 1, options)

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

/** The totals of one month or period beside those of another */
export function compareTotals(current: Totals, previous: Totals): TotalsChange {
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
  member: Member,
  month: string,
  count: number,
  options: ReadOptions = {}
): Promise<MonthTotals[]> {
  const { series } = await seriesAndTotals(member, { month, count }, [], options)

  return series
}

/**
 * "monthSeries", and beside it the totals of some periods, each from its first day to its
 * last. In one query, so that no entry is read twice. No two periods may have a day in
 * common.
 */
export async function seriesAndTotals(
  member: Member,
  { month, count }: { month: string; count: number },
  periods: Period[],
  options: ReadOptions = {}
): Promise<{ series: MonthTotals[]; totals: Totals[] }> {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`${count} is not a number of months`)
  }

  const months = [month]
  while (months.length < count) months.unshift(previousMonth(months[0]))
  const ofSeries = { start: monthRange(months[0]).start, end: monthRange(month).end }
  const sums = await sumsByMonth(member, ofSeries, periods, options)

  return {
    series: months.map((each) => ({
      month: each,
      ...totalsOf(sums.filter((row) => row.month === each)),
    })),
    totals: periods.map((_, index) => totalsOf(sums.filter((row) => row.period === index))),
  }
}

type MonthSums = Totals & {
  month: string
  /** Which of the periods, or null for days in none of them */
  period: number | null
}

/**
 * The totals of each month that has entries the member can see, from the first day of all
 * of these to the last. A month that a period begins or ends in has a row for each part.
 */
async function sumsByMonth(
  member: Member,
  ofSeries: Period,
  periods: Period[],
  options: ReadOptions
): Promise<MonthSums[]> {
  const all = [ofSeries, ...periods]
  const start = all.map((one) => one.start).reduce((a, b) => (a < b ? a : b))
  const end = all.map((one) => one.end).reduce((a, b) => (a > b ? a : b))
  const which = periods.map((_, index) => `when date between ? and ? then ${index}`).join(' ')
  const client = options.client ?? db.connection()
  const viewable = viewableAccountIds(member).toSQL()

  // Every expense, and the income that the member can see. Income has only an account it
  // arrived in, an expense only one it left
  return onlyVisibleEntries(client.query().from('transactions'), member)
    .whereIn('type', ['income', 'expense'])
    .whereBetween('date', [start, end])
    .select(
      client.raw(`to_char(date, 'YYYY-MM') as month`),
      client.raw(
        `${which ? `case ${which} end` : 'null::int'} as period`,
        periods.flatMap((one) => [one.start, one.end])
      ),
      client.raw(`coalesce(sum(amount) filter (where type = 'income'), 0) as income`),
      client.raw(`coalesce(sum(amount) filter (where type = 'expense'), 0) as expense`),
      client.raw(
        `coalesce(sum(case type when 'income' then amount else -amount end)
          filter (where coalesce(from_account_id, to_account_id) in (${viewable.sql})), 0) as net`,
        viewable.bindings as any[]
      )
    )
    .groupByRaw('1, 2')
}

function totalsOf(rows: MonthSums[]): Totals {
  const sum = (key: keyof Totals) => rows.reduce((total, row) => total + row[key], 0)

  return { income: sum('income'), expense: sum('expense'), net: sum('net') }
}

/**
 * What was spent or earned in a month, by category, rolled up to parents. Spending is
 * the same for everyone, so it takes no person. Income does.
 */
export async function categoryTotals(
  household: HouseholdRef,
  month: string,
  kind: 'expense',
  options?: ReadOptions
): Promise<CategoryTotals>
export async function categoryTotals(
  member: Member,
  month: string,
  kind: CategoryKind,
  options?: ReadOptions
): Promise<CategoryTotals>
export async function categoryTotals(
  whose: HouseholdRef | Member,
  month: string,
  kind: CategoryKind,
  options: ReadOptions = {}
): Promise<CategoryTotals> {
  // Beside itself, so that no entry of the month before is read for nothing
  const range = monthRange(month)
  const comparison = await comparePeriods(whose as Member, range, range, kind, options)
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

type ContributionRow = ContributionSums & {
  id: number
  name: string
  former: boolean
  allHousehold: number
  allPersonal: number
  allTotal: number
  allSpentOnThem: number
}

/** "periodContributions" of a month */
export async function contributions(
  member: Member,
  month: string,
  options: ReadOptions = {}
): Promise<Contributions> {
  return { month, ...(await periodContributions(member, monthRange(month), options)) }
}

/**
 * Who paid what of the household's spending in a period. Whoever owns the account
 * the money left paid it, not who recorded it. All members see every expense, so
 * it is the same for each of them.
 */
export async function periodContributions(
  member: Member,
  { start, end }: Period,
  options: ReadOptions = {}
): Promise<PeriodContributions> {
  const client = options.client ?? db.connection()

  // One query, so that all figures are of the same moment. Every expense was paid
  // from the account of someone who is or was a member (PostgreSQL sees to that), so
  // none is left out.
  const { rows }: { rows: ContributionRow[] } = await client.rawQuery(
    `with spent as (
        select from_owner_id, personal_for_id, amount from transactions
        where household_id = :householdId and type = 'expense'
          and date between :start and :end
      ),
      paid as (
        select from_owner_id as user_id,
          coalesce(sum(amount) filter (where personal_for_id is null), 0) as household,
          coalesce(sum(amount) filter (where personal_for_id is not null), 0) as personal,
          sum(amount) as total
        from spent group by 1
      ),
      received as (
        select personal_for_id as user_id, sum(amount) as amount
        from spent where personal_for_id is not null group by 1
      ),
      each_member as (
        select users.id,
          ${displayNameSql} as name,
          members.left_at is not null as former,
          coalesce(paid.household, 0) as household,
          coalesce(paid.personal, 0) as personal,
          coalesce(paid.total, 0) as total,
          coalesce(received.amount, 0) as "spentOnThem"
        from household_members as members
        join users on users.id = members.user_id
        left join paid on paid.user_id = users.id
        left join received on received.user_id = users.id
        where members.household_id = :householdId
          and (members.left_at is null or num_nonnulls(paid.user_id, received.user_id) > 0)
      )
      select *,
        sum(household) over () as "allHousehold",
        sum(personal) over () as "allPersonal",
        sum(total) over () as "allTotal",
        sum("spentOnThem") over () as "allSpentOnThem"
      from each_member
      order by lower(name), id`,
    { householdId: member.householdId, start, end }
  )
  const [first] = rows

  return {
    members: rows.map(({ id, name, former, household, personal, total, spentOnThem }) => ({
      person: { id, name, former },
      household,
      personal,
      total,
      spentOnThem,
    })),
    totals: {
      household: first?.allHousehold ?? 0,
      personal: first?.allPersonal ?? 0,
      total: first?.allTotal ?? 0,
      spentOnThem: first?.allSpentOnThem ?? 0,
    },
  }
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

/**
 * A month beside the one before it, by category, rolled up to parents. Like
 * "categoryTotals", it needs a person for income only.
 */
export async function compareMonths(
  household: HouseholdRef,
  month: string,
  kind: 'expense',
  options?: ReadOptions
): Promise<MonthComparison>
export async function compareMonths(
  member: Member,
  month: string,
  kind: CategoryKind,
  options?: ReadOptions
): Promise<MonthComparison>
export async function compareMonths(
  whose: HouseholdRef | Member,
  month: string,
  kind: CategoryKind,
  options: ReadOptions = {}
): Promise<MonthComparison> {
  const before = previousMonth(month)
  const comparison = await comparePeriods(
    whose as Member,
    monthRange(month),
    monthRange(before),
    kind,
    options
  )

  return { month, previousMonth: before, ...comparison }
}

/**
 * A period beside the one that ends just before it, by category, rolled up to parents.
 * Like "categoryTotals", it needs a person for income only.
 */
export async function comparePeriods(
  household: HouseholdRef,
  period: Period,
  previous: Period,
  kind: 'expense',
  options?: ReadOptions
): Promise<PeriodComparison>
export async function comparePeriods(
  member: Member,
  period: Period,
  previous: Period,
  kind: CategoryKind,
  options?: ReadOptions
): Promise<PeriodComparison>
export async function comparePeriods(
  whose: HouseholdRef | Member,
  { start, end }: Period,
  before: Period,
  kind: CategoryKind,
  options: ReadOptions = {}
): Promise<PeriodComparison> {
  const client = options.client ?? db.connection()
  const query = client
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
    .where('transactions.household_id', whose.householdId)
    .where('transactions.type', kind)
    .whereBetween('date', [before.start, end])
    .groupBy('categories.id', 'parent.id')
  // Every expense is visible, so only income needs to know to whom
  if (kind === 'income') onlyVisibleEntries(query, whose as Member)
  const rows: CategorySums[] = await query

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

  return { kind, ...changeOf(current, previous), categories }
}

function changeOf(current: number, previous: number): Change {
  return { current, previous, change: current - previous }
}

function largestFirst(a: SubcategoryChange, b: SubcategoryChange) {
  return b.current - a.current || a.name.localeCompare(b.name, 'en') || a.categoryId - b.categoryId
}
