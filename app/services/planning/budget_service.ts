import Budget from '#models/budget'
import Category from '#models/category'
import SavingsTarget from '#models/savings_target'
import { DateTime } from 'luxon'
import { currentMonth, isMonth } from '#utils/dates'
import { amountProblem } from '#shared/money'
import { isId } from '#utils/ids'
import { lockCategory } from '#services/ledger/entry_rules'
import { categoryTotals, personalMonthTotals } from '#services/ledger/report_service'
import type { HouseholdRef, Member, PersonRef } from '#services/members/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { inTransaction, type ReadOptions, type WriteOptions } from '#utils/in_transaction'
import BudgetException from '#exceptions/budget_exception'

/**
 * Limits of expense categories, and savings targets. Amounts are
 * whole paisa, months are "YYYY-MM" text, and null means "no limit".
 *
 * A default limit has a row for each month in which it was changed, and applies
 * until the next one. Changes always start in the current month, so earlier
 * months keep the limit they had. A removed default is a row without an amount.
 * An override replaces the default in one month, and can also be "no limit".
 * The savings target works like a default limit.
 *
 * Limits belong to the household of their category. Their functions take the
 * household, and to it the categories of others do not exist. A savings target
 * belongs to a person, and is the same in all their households.
 *
 * Locking: a write locks its category "for share", as entries do, so that the
 * category cannot be archived or deleted meanwhile. Two requests saving the same
 * limit, or the same person's target, meet at a unique constraint, and the last
 * one wins.
 */

/** Tests pass their own "now", which decides the current month */
type DefaultOptions = WriteOptions & { now?: Date }

/**
 * Sets the limit of a category from the current month on, or removes it with
 * null
 */
export async function setDefaultLimit(
  household: HouseholdRef,
  categoryId: number,
  amount: number | null,
  { client, now }: DefaultOptions = {}
): Promise<void> {
  checkAmount(amount, 'limit')
  const fromMonth = currentMonth(now)

  await inTransaction({ client }, async (trx) => {
    await checkCategory(household, categoryId, amount, trx)
    await upsert('category_limits', { category_id: categoryId, from_month: fromMonth }, amount, trx)
  })
}

/**
 * Sets the limit of a category for one month, past or future, whatever its
 * default is. Null means no limit that month.
 */
export async function setMonthLimit(
  household: HouseholdRef,
  categoryId: number,
  month: string,
  amount: number | null,
  { client }: WriteOptions = {}
): Promise<void> {
  checkMonth(month)
  checkAmount(amount, 'limit')

  await inTransaction({ client }, async (trx) => {
    await checkCategory(household, categoryId, amount, trx)
    await upsert('budgets', { category_id: categoryId, month }, amount, trx)
  })
}

/** Returns a month to the default limit. Does nothing if it has no override. */
export async function clearMonthLimit(
  household: HouseholdRef,
  categoryId: number,
  month: string,
  { client }: WriteOptions = {}
): Promise<void> {
  checkMonth(month)

  await inTransaction({ client }, async (trx) => {
    await checkCategory(household, categoryId, null, trx)
    await Budget.query({ client: trx }).where({ categoryId, month }).delete()
  })
}

/**
 * Sets what a person wants to save each month, from the current month on, or
 * removes it with null
 */
export async function setSavingsTarget(
  person: PersonRef,
  amount: number | null,
  { client, now }: DefaultOptions = {}
): Promise<void> {
  checkAmount(amount, 'target')
  const fromMonth = currentMonth(now)

  await inTransaction({ client }, (trx) =>
    upsert('savings_targets', { user_id: person.id, from_month: fromMonth }, amount, trx)
  )
}

/** A person's savings target that applies to a month, or null */
export async function savingsTarget(
  person: PersonRef,
  month: string,
  { client }: ReadOptions = {}
): Promise<number | null> {
  const [target] = await savingsTargets(person, [month], { client })

  return target
}

/** The same for several months, in their order, in one query */
async function savingsTargets(
  person: PersonRef,
  months: string[],
  { client }: ReadOptions
): Promise<(number | null)[]> {
  for (const month of months) checkMonth(month)
  // One for each month in which it was changed, so there are few
  const changes = await SavingsTarget.query({ client })
    .where('userId', person.id)
    .orderBy('fromMonth', 'desc')

  return months.map((month) => changes.find((row) => row.fromMonth <= month)?.amount ?? null)
}

export type LimitSource = 'default' | 'override'

export type BudgetCategory = {
  categoryId: number
  name: string
  archived: boolean
  /** The limit that applies this month, or null */
  limit: number | null
  /**
   * Where the limit comes from. "override" with a null limit means that this
   * month was set to no limit. Null means that there is no default either.
   */
  source: LimitSource | null
  /** The default for this month, also when it is overridden */
  defaultLimit: number | null
  /** With its subcategories */
  spent: number
  /** Limit minus spent: negative when overspent, null without a limit */
  saved: number | null
  /** Spent as much as the limit, or more */
  reached: boolean
}

export type TopBudgetCategory = BudgetCategory & { subcategories: BudgetCategory[] }

export type BudgetTotals = {
  /**
   * The sum of the limits. A parent's limit covers its subcategories, so their
   * limits only count when the parent has none.
   */
  limit: number
  /** Spent within those limits */
  spent: number
  /** Limit minus spent */
  saved: number
  /** Spent under no limit. With "spent", it adds up to "expense". */
  unlimited: number
  /** Everything spent this month */
  expense: number
}

/** A person's own, unlike the rest of the overview */
export type SavingsProgress = {
  target: number | null
  /** Income minus expense of their own accounts, in all their households */
  net: number
  /** Net minus target: negative when short of it, null without a target */
  difference: number | null
  reached: boolean
}

export type BudgetOverview = {
  month: string
  /**
   * Active expense categories, and archived ones with spending this month, by
   * name
   */
  categories: TopBudgetCategory[]
  totals: BudgetTotals
  savings: SavingsProgress
}

/** What changing them starts from, which is the current month, whichever one is viewed */
export type BudgetSettings = {
  /** The default limit of each expense category, by id */
  usualLimits: Record<number, number | null>
  currentTarget: number | null
  /** Whether there is an active expense category that someone added */
  hasCustom: boolean
}

/**
 * Every limit of a month beside what was spent in the household, and the
 * person's own savings. Also what the forms of its page need to change them.
 */
export async function budgetOverview(
  member: Member,
  month: string,
  { now, ...options }: ReadOptions & { now?: Date } = {}
): Promise<BudgetOverview & BudgetSettings> {
  checkMonth(month)
  const current = currentMonth(now)

  // Spending first: a category with entries cannot be deleted, so all of these
  // are among the categories read after it
  const spending = await spendingByCategory(member, month, options)
  const rows = await categoriesWithLimits(member, month, { ...options, usualIn: current })
  const { net } = await personalMonthTotals(member, month, options)
  const [target, currentTarget] = await savingsTargets(member, [month, current], options)

  const shown = rows.filter((row) => !row.archivedAt || spending.byId.has(row.id))
  const categories = shown
    .filter((row) => row.parentId === null)
    .map((row) => ({
      ...toBudget(row, spending.byId),
      subcategories: shown
        .filter((child) => child.parentId === row.id)
        .map((child) => toBudget(child, spending.byId)),
    }))

  return {
    month,
    categories,
    totals: addUp(categories, spending.total),
    savings: {
      target,
      net,
      difference: target === null ? null : net - target,
      reached: target !== null && net >= target,
    },
    usualLimits: Object.fromEntries(rows.map((row) => [row.id, row.$extras.usualLimit])),
    currentTarget,
    hasCustom: rows.some((row) => row.systemKey === null && row.archivedAt === null),
  }
}

export type LimitStatus = {
  categoryId: number
  name: string
  limit: number
  spent: number
  reached: boolean
}

/**
 * The limits that an expense in this category counts toward: its own, then its
 * parent's. Those without a limit that month are left out.
 *
 * With "client", it sees what that transaction has written. It takes no locks,
 * so other people's commits can still land between two calls.
 */
export async function limitStatuses(
  household: HouseholdRef,
  categoryId: number,
  month: string,
  options: ReadOptions = {}
): Promise<LimitStatus[]> {
  checkMonth(month)
  if (!isId(categoryId)) return []

  const rows = await categoriesWithLimits(household, month, { ...options, categoryId })
  if (rows.every((row) => limitOf(row).limit === null)) return []

  const { byId } = await spendingByCategory(household, month, options)

  return rows
    .sort((a, b) => Number(b.id === categoryId) - Number(a.id === categoryId))
    .flatMap((row) => {
      const { name, limit, spent, reached } = toBudget(row, byId)

      return limit === null ? [] : [{ categoryId: row.id, name, limit, spent, reached }]
    })
}

/** What each category with entries spent, subcategories included */
async function spendingByCategory(household: HouseholdRef, month: string, options: ReadOptions) {
  const { categories, total } = await categoryTotals(household, month, 'expense', options)
  const byId = new Map(
    categories
      .flatMap((category) => [category, ...category.subcategories])
      .map((category) => [category.categoryId, category.total])
  )

  return { byId, total }
}

/**
 * Expense categories by name, with their limits for a month in "$extras". Only
 * one category and its parent when "categoryId" is given. With "usualIn", also the
 * default limit of that other month, as "usualLimit".
 */
function categoriesWithLimits(
  { householdId }: HouseholdRef,
  month: string,
  { client, categoryId, usualIn }: ReadOptions & { categoryId?: number; usualIn?: string }
): Promise<Category[]> {
  const query = Category.query({ client })

  return query
    .select('categories.*')
    .select(
      'budgets.amount as overrideLimit',
      'defaults.amount as defaultLimit',
      query.client.raw('budgets.id is not null as overridden')
    )
    .joinRaw('left join budgets on budgets.category_id = categories.id and budgets.month = ?', [
      month,
    ])
    .joinRaw(defaultLimitIn('defaults'), [month])
    .if(usualIn, (also) =>
      also.select('usual.amount as usualLimit').joinRaw(defaultLimitIn('usual'), [usualIn!])
    )
    .where('categories.household_id', householdId)
    .where('categories.kind', 'expense')
    .if(categoryId, (only) =>
      only.whereRaw(
        'categories.id in (select unnest(array[id, parent_id]) from categories where id = ?)',
        [categoryId!]
      )
    )
    .orderByRaw('lower(categories.name), categories.id')
}

/** Takes the month */
const defaultLimitIn = (name: string) => `left join lateral (
  select amount from category_limits
  where category_id = categories.id and from_month <= ?
  order by from_month desc limit 1
) as ${name} on true`

function limitOf(row: Category): Pick<BudgetCategory, 'limit' | 'source' | 'defaultLimit'> {
  const { overridden, overrideLimit, defaultLimit } = row.$extras as {
    overridden: boolean
    overrideLimit: number | null
    defaultLimit: number | null
  }
  if (overridden) return { limit: overrideLimit, source: 'override', defaultLimit }

  return { limit: defaultLimit, source: defaultLimit === null ? null : 'default', defaultLimit }
}

function toBudget(row: Category, spending: Map<number, number>): BudgetCategory {
  const limits = limitOf(row)
  const spent = spending.get(row.id) ?? 0

  return {
    categoryId: row.id,
    name: row.name,
    archived: row.archivedAt !== null,
    ...limits,
    spent,
    saved: limits.limit === null ? null : limits.limit - spent,
    reached: limits.limit !== null && spent >= limits.limit,
  }
}

function addUp(categories: TopBudgetCategory[], expense: number): BudgetTotals {
  // Each expense is in at most one of these
  const counted = categories.flatMap((category) =>
    category.limit === null ? category.subcategories : [category]
  )

  let limit = 0
  let spent = 0
  for (const category of counted) {
    if (category.limit === null) continue
    limit += category.limit
    spent += category.spent
  }

  return { limit, spent, saved: limit - spent, unlimited: expense - spent, expense }
}

function checkMonth(month: string) {
  if (!isMonth(month)) throw new BudgetException('month', 'Choose a valid month')
}

function checkAmount(amount: number | null, what: 'limit' | 'target') {
  if (amount === null) return
  const problem = amountProblem(amount, `a ${what}`)
  if (problem) throw new BudgetException('amount', problem)
}

/**
 * Locks the category of a limit and checks that it can have this one. Taking a
 * limit away from an archived category is fine.
 */
async function checkCategory(
  household: HouseholdRef,
  id: number,
  amount: number | null,
  client: TransactionClientContract
) {
  const category = await lockCategory(household, id, client)
  if (!category) {
    throw new BudgetException('categoryId', 'This category does not exist')
  }
  if (category.kind !== 'expense') {
    throw new BudgetException('categoryId', 'Only expense categories can have a limit')
  }
  if (category.archivedAt && amount !== null) {
    throw new BudgetException(
      'categoryId',
      `"${category.name}" is archived. Restore it before setting a limit`
    )
  }
}

/**
 * Inserts a row, or changes the amount of the one that has these keys. Takes the
 * table's name because "Model.table" is wrong until the model is first used.
 */
async function upsert(
  table: 'category_limits' | 'budgets' | 'savings_targets',
  keys: Record<string, string | number>,
  amount: number | null,
  client: TransactionClientContract
) {
  const now = DateTime.now().toJSDate()

  await client
    .insertQuery()
    .table(table)
    .insert({ ...keys, amount, created_at: now, updated_at: now })
    .onConflict(Object.keys(keys))
    .merge(['amount', 'updated_at'])
}
