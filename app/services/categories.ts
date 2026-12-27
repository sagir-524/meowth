import Category from '#models/category'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { onlyVisibleEntries } from '#services/account_access'
import type { HouseholdRef, Member } from '#services/households'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Categories and subcategories. There are two levels only: a subcategory has a
 * parent, and a parent has no parent. Both have the same kind (income or
 * expense).
 *
 * Each household has its own. Every function takes the household, and to it the
 * categories of others do not exist.
 *
 * Locking: every write locks the rows it reads or changes "for update", in id
 * order, before it checks the rules. A child is created, moved or restored
 * under its parent only while the parent is locked, so two people acting at
 * once cannot build a third level or an active child under an archived parent.
 */

export type CategoryKind = Category['kind']

export type CategoryField = 'category' | 'name' | 'kind' | 'parentId'

/**
 * Thrown for input that breaks a business rule. The message can be shown to
 * people. "category" means the category itself, not one input.
 */
export class CategoryError extends Error {
  name = 'CategoryError'

  constructor(
    readonly field: CategoryField,
    message: string
  ) {
    super(message)
  }
}

export type CategoryInput = {
  name: string
  /** Create only: a category's kind never changes */
  kind?: CategoryKind
  /** null for a parent category */
  parentId?: number | null
}

const MAX_ID = 2_147_483_647
const NAME_TAKEN = 'categories_active_name_unique'

export type CategoryRow = {
  category: Category
  parentName: string | null
  /**
   * Has entries that the member can see, so it cannot be deleted. Others keep it from
   * being deleted too, but only trying it tells that.
   */
  hasEntries: boolean
  /** Has subcategories, archived ones too, so it cannot be deleted */
  hasChildren: boolean
  /** Active subcategories, which are archived along with it */
  activeChildren: number
}

/** The categories that every household has, found by their key */
const BUILT_IN = [
  { systemKey: 'bank_charges', name: 'Bank charges', kind: 'expense' },
  { systemKey: 'unrecorded_cash_expense', name: 'Unrecorded cash', kind: 'expense' },
  { systemKey: 'unrecorded_cash_income', name: 'Unrecorded cash', kind: 'income' },
] as const

/** Gives a new household its built-in categories. Pass the transaction that creates it. */
export async function addBuiltInCategories(
  { householdId }: HouseholdRef,
  client: QueryClientContract
): Promise<void> {
  await Category.createMany(
    BUILT_IN.map((category) => ({ ...category, householdId })),
    { client }
  )
}

/** Every category, archived ones too, by name */
export async function categoryOverview(member: Member): Promise<CategoryRow[]> {
  const used: { id: number }[] = await onlyVisibleEntries(db.from('transactions'), member)
    .whereNotNull('category_id')
    .distinct('category_id as id')
  const usedIds = new Set(used.map(({ id }) => id))
  const rows = await Category.query()
    .where('householdId', member.householdId)
    .select('categories.*')
    .select(
      db.raw(
        'exists (select 1 from categories as child where child.parent_id = categories.id) as "hasChildren"'
      ),
      db.raw(
        '(select count(*)::int from categories as child where child.parent_id = categories.id and child.archived_at is null) as "activeChildren"'
      )
    )
    .orderByRaw('lower(name), id')

  const names = new Map(rows.map((row) => [row.id, row.name]))

  return rows.map((row) => ({
    category: row,
    parentName: row.parentId === null ? null : (names.get(row.parentId) ?? null),
    hasEntries: usedIds.has(row.id),
    hasChildren: Boolean(row.$extras.hasChildren),
    activeChildren: Number(row.$extras.activeChildren),
  }))
}

/** A category by id, or a "row not found" error, which is shown as a 404 */
export async function findCategoryOrFail(
  household: HouseholdRef,
  id: number,
  client?: TransactionClientContract
) {
  return ownCategories(household, client).where('id', safeId(id)).firstOrFail()
}

export async function createCategory(
  household: HouseholdRef,
  input: CategoryInput
): Promise<Category> {
  const name = checkName(input.name)
  const kind = checkKind(input.kind)
  const parentId = input.parentId ?? null

  return mapConflicts(name, () =>
    db.transaction(async (client) => {
      if (parentId !== null) {
        const parent = await lockParent(household, parentId, client)
        checkParent(parent, kind, null)
      }

      const { householdId } = household
      return Category.create({ householdId, name, kind, parentId }, { client })
    })
  )
}

/**
 * Renames a category or moves it under another parent, or to the top. Its kind
 * does not change.
 */
export async function updateCategory(
  household: HouseholdRef,
  id: number,
  input: CategoryInput
): Promise<Category> {
  const name = checkName(input.name)
  const parentId = input.parentId ?? null

  return mapConflicts(name, () =>
    db.transaction(async (client) => {
      // Both rows are locked in one statement, so the order is always by id
      const rows = await lockRows(household, [id, parentId], client)
      const category = await findLockedOrFail(household, id, rows, client)
      if (category.archivedAt) {
        throw new CategoryError('category', 'Restore this category before changing it')
      }
      if (category.systemKey) {
        throw new CategoryError('category', 'Built-in categories cannot be changed')
      }
      if (parentId === category.id) {
        throw new CategoryError('parentId', 'A category cannot be its own parent')
      }

      if (parentId !== null) {
        if (await hasChildren(household, category.id, client)) {
          throw new CategoryError(
            'parentId',
            'This category has subcategories, so it cannot be moved under another one'
          )
        }
        const parent = rows.find((row) => row.id === parentId)
        if (!parent) throw new CategoryError('parentId', 'This category does not exist')
        checkParent(parent, category.kind, category.id)
      }

      category.merge({ name, parentId })
      return category.useTransaction(client).save()
    })
  )
}

/**
 * Hides a category. Its active subcategories are hidden with it, in the same
 * transaction.
 */
export async function archiveCategory(household: HouseholdRef, id: number): Promise<Category> {
  return db.transaction(async (client) => {
    // Together with its children, so that the order is by id as in other writes
    const rows = await ownCategories(household, client)
      .where((query) => query.where('id', safeId(id)).orWhere('parentId', safeId(id)))
      .orderBy('id')
      .forUpdate()
    const category = await findLockedOrFail(household, id, rows, client)
    if (category.archivedAt) return category
    if (category.systemKey) {
      throw new CategoryError('category', 'Built-in categories cannot be archived')
    }

    // Looked up again now that the parent is locked: the first query does not
    // return a child that was added while it waited for the lock
    const now = DateTime.now()
    const children = await ownCategories(household, client)
      .where('parentId', category.id)
      .whereNull('archivedAt')
      .orderBy('id')
      .forUpdate()
    for (const child of children) {
      child.archivedAt = now
      await child.save()
    }

    category.archivedAt = now
    return category.useTransaction(client).save()
  })
}

/**
 * Shows a category again. A subcategory needs its parent to be active. Restoring
 * a parent does not restore its subcategories.
 */
export async function restoreCategory(household: HouseholdRef, id: number): Promise<Category> {
  const current = await findCategoryOrFail(household, id)
  let name = current.name

  try {
    return await db.transaction(async (client) => {
      // The parent is locked with the child, so that an archive cannot race it
      const rows = await lockRows(household, [id, current.parentId], client)
      const category = await findLockedOrFail(household, id, rows, client)
      name = category.name

      if (category.systemKey) {
        throw new CategoryError('category', 'Built-in categories cannot be changed')
      }
      if (category.parentId !== null) {
        const parent = rows.find((row) => row.id === category.parentId)
        if (!parent) {
          throw new CategoryError('category', 'This category was just moved. Try again')
        }
        if (parent.archivedAt) {
          throw new CategoryError('category', `Restore "${parent.name}" first`)
        }
      }

      category.archivedAt = null
      return category.useTransaction(client).save()
    })
  } catch (error) {
    if (isConflict(error, NAME_TAKEN)) {
      throw new CategoryError(
        'category',
        `"${name}" cannot be restored: another active category here has this name. Rename that one first`
      )
    }
    throw error
  }
}

/**
 * Removes a category that was never used, also not by a scheduled cost, and has
 * no subcategories, archived ones included.
 */
export async function deleteCategory(household: HouseholdRef, id: number): Promise<Category> {
  return db.transaction(async (client) => {
    const rows = await lockRows(household, [id], client)
    const category = await findLockedOrFail(household, id, rows, client)
    if (category.systemKey) {
      throw new CategoryError('category', 'Built-in categories cannot be deleted')
    }
    if (await hasChildren(household, category.id, client)) {
      throw new CategoryError('category', 'Delete its subcategories first')
    }
    const entry = await Transaction.query({ client }).where('categoryId', category.id).first()
    if (entry) {
      throw new CategoryError('category', 'This category has entries, so it can only be archived')
    }
    const item = await ScheduledItem.query({ client }).where('categoryId', category.id).first()
    if (item) {
      throw new CategoryError(
        'category',
        `The scheduled cost "${item.name}" uses this category. Change or delete it first`
      )
    }

    await category.useTransaction(client).delete()
    return category
  })
}

export const STARTER_EXPENSE: { name: string; children?: string[] }[] = [
  { name: 'Food', children: ['Groceries', 'Eating out'] },
  { name: 'Housing', children: ['Rent', 'Repairs'] },
  { name: 'Utilities', children: ['Electricity', 'Gas', 'Water', 'Internet', 'Mobile'] },
  { name: 'Transport' },
  { name: 'Health' },
  { name: 'Education' },
  { name: 'Family' },
  { name: 'Clothing' },
  { name: 'Entertainment' },
  { name: 'Gifts and charity' },
]

export const STARTER_INCOME = ['Salary', 'Business', 'Gifts', 'Other income']

const STARTER_LOCK = 'categories_starter'

/**
 * Adds common categories for a household in Bangladesh. It only runs while the
 * household has no custom category. A second call, even at the same moment, is
 * refused.
 * Returns how many categories were added.
 */
export async function addStarterCategories(household: HouseholdRef): Promise<number> {
  const { householdId } = household

  try {
    return await db.transaction(async (client) => {
      // A second call waits here, then sees the first one's committed rows
      await client.rawQuery('select pg_advisory_xact_lock(hashtext(?), ?)', [
        STARTER_LOCK,
        householdId,
      ])

      const custom = await ownCategories(household, client).whereNull('systemKey').first()
      if (custom) {
        throw new CategoryError(
          'category',
          'Categories already exist, so the starter set cannot be added'
        )
      }

      let count = 0
      for (const { name, children = [] } of STARTER_EXPENSE) {
        const parent = await Category.create({ householdId, name, kind: 'expense' }, { client })
        count++
        for (const child of children) {
          await Category.create(
            { householdId, name: child, kind: 'expense', parentId: parent.id },
            { client }
          )
          count++
        }
      }
      for (const name of STARTER_INCOME) {
        await Category.create({ householdId, name, kind: 'income' }, { client })
        count++
      }

      return count
    })
  } catch (error) {
    // A custom category saved between the check and the insert
    if (isConflict(error, NAME_TAKEN)) {
      throw new CategoryError(
        'category',
        'Categories were added at the same time. Nothing was changed'
      )
    }
    throw error
  }
}

function checkName(value: string) {
  const name = value.trim()
  if (name.length === 0) throw new CategoryError('name', 'Enter the name')
  if (name.length > 100) throw new CategoryError('name', 'The name must be 100 characters or fewer')

  return name
}

function checkKind(kind: unknown): CategoryKind {
  if (kind !== 'income' && kind !== 'expense') {
    throw new CategoryError('kind', 'Choose income or expense')
  }
  return kind
}

/** Every query of this service starts here, so none reaches another household */
function ownCategories({ householdId }: HouseholdRef, client?: TransactionClientContract) {
  return Category.query({ client }).where('householdId', householdId)
}

/** An id that does not fit the column would be a database error, so it finds nothing */
function safeId(id: number) {
  return Number.isInteger(id) && id > 0 && id <= MAX_ID ? id : 0
}

/** Locks the rows with these ids, in id order. Missing ids are skipped. */
async function lockRows(
  household: HouseholdRef,
  ids: (number | null)[],
  client: TransactionClientContract
) {
  const sorted = [...new Set(ids)]
    .filter((id): id is number => id !== null && safeId(id) !== 0)
    .sort((a, b) => a - b)
  if (sorted.length === 0) return []

  return ownCategories(household, client).whereIn('id', sorted).orderBy('id').forUpdate()
}

/** Finds the row with this id among locked rows, or fails as a missing row (404) */
async function findLockedOrFail(
  household: HouseholdRef,
  id: number,
  rows: Category[],
  client: TransactionClientContract
) {
  const row = rows.find((item) => item.id === id)
  if (row) return row

  // Not among the locked rows: it does not exist, or is not the one asked for
  return findCategoryOrFail(household, id, client)
}

/** Locks a parent for a write under it, and refuses a missing one */
async function lockParent(household: HouseholdRef, id: number, client: TransactionClientContract) {
  const [parent] = await lockRows(household, [id], client)
  if (!parent) throw new CategoryError('parentId', 'This category does not exist')

  return parent
}

async function hasChildren(household: HouseholdRef, id: number, client: TransactionClientContract) {
  return Boolean(await ownCategories(household, client).where('parentId', id).first())
}

/** Checks a parent that a category is about to get. The parent is locked. */
function checkParent(parent: Category, kind: CategoryKind, self: number | null) {
  if (parent.id === self) {
    throw new CategoryError('parentId', 'A category cannot be its own parent')
  }
  if (parent.kind !== kind) {
    throw new CategoryError('parentId', 'The parent must be of the same kind')
  }
  if (parent.archivedAt) {
    throw new CategoryError('parentId', `"${parent.name}" is archived. Choose another parent`)
  }
  if (parent.systemKey) {
    throw new CategoryError('parentId', 'Built-in categories cannot have subcategories')
  }
  if (parent.parentId !== null) {
    throw new CategoryError('parentId', 'Only top-level categories can be parents')
  }
}

async function mapConflicts<T>(name: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (isConflict(error, NAME_TAKEN)) {
      throw new CategoryError('name', `Another category here already has the name "${name}"`)
    }
    throw error
  }
}

function isConflict(error: unknown, constraint: string) {
  const { code, constraint: refusedBy } = error as { code?: string; constraint?: string }

  return code === '23505' && refusedBy === constraint
}
