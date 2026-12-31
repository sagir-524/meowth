import Category from '#models/category'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { createEntry } from '#services/ledger/ledger_service'
import { today } from '#utils/dates'
import {
  STARTER_EXPENSE,
  STARTER_INCOME,
  addStarterCategories,
  archiveCategory,
  categoryOverview,
  createCategory,
  deleteCategory,
  restoreCategory,
  updateCategory,
} from '#services/planning/category_service'
import {
  createAccount,
  createCategory as category,
  createPerson,
  giveAccess,
} from '#tests/helpers/ledger'
import { firstMember, memberFor, removePeople } from '#tests/helpers/households'
import type { Member } from '#services/households/member'
import CategoryException from '#exceptions/category_exception'
import type { CategoryField } from '#exceptions/category_exception'

/** The first person, in the household that "createCategory" and "createPerson" use. Set before each test. */
let ours: Member

async function inOurHousehold() {
  ours = await firstMember()
}

async function assertRefused(
  assert: Assert,
  field: CategoryField,
  message: RegExp,
  write: () => Promise<unknown>
) {
  try {
    await write()
  } catch (error) {
    if (!(error instanceof CategoryException)) throw error
    assert.equal(error.field, field)
    assert.match(error.message, message)
    return
  }
  assert.fail('Expected a CategoryException')
}

/** Reads a row as it is in the database */
const fresh = (id: number) => Category.findOrFail(id)

/** The archive date of a row as it is in the database, or null */
async function archivedAt(id: number) {
  const row = await fresh(id)
  return row.archivedAt
}

/** Whether any category has a parent that itself has a parent */
async function deepest() {
  const { rows } = await db.rawQuery(`
    select count(*)::int as n from categories c
    join categories p on p.id = c.parent_id
    where p.parent_id is not null`)
  return rows[0].n as number
}

test.group('Category service', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('creates a main category and a subcategory of the same kind', async ({ assert }) => {
    const food = await createCategory(ours, { name: '  Food  ', kind: 'expense' })
    const groceries = await createCategory(ours, {
      name: 'Groceries',
      kind: 'expense',
      parentId: food.id,
    })

    assert.equal(food.name, 'Food')
    assert.isNull(food.parentId)
    assert.equal(groceries.parentId, food.id)
  })

  test('refuses a parent of the other kind', async ({ assert }) => {
    const salary = await category({ name: 'Salary', kind: 'income' })

    await assertRefused(assert, 'parentId', /same kind/, () =>
      createCategory(ours, { name: 'Bonus', kind: 'expense', parentId: salary.id })
    )
  })

  test('refuses an archived, built-in or missing parent', async ({ assert }) => {
    const old = await category({ name: 'Old', archivedAt: null })
    await archiveCategory(ours, old.id)
    const builtIn = await Category.findByOrFail('systemKey', 'bank_charges')

    await assertRefused(assert, 'parentId', /is archived/, () =>
      createCategory(ours, { name: 'Sub', kind: 'expense', parentId: old.id })
    )
    await assertRefused(assert, 'parentId', /Built-in/, () =>
      createCategory(ours, { name: 'Sub', kind: 'expense', parentId: builtIn.id })
    )
    await assertRefused(assert, 'parentId', /does not exist/, () =>
      createCategory(ours, { name: 'Sub', kind: 'expense', parentId: 2_000_000_000 })
    )
  })

  test('limits the tree to two levels when creating', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })

    await assertRefused(assert, 'parentId', /Only top-level/, () =>
      createCategory(ours, { name: 'Veg', kind: 'expense', parentId: groceries.id })
    )
  })

  test('refuses a second active name under the same parent', async ({ assert }) => {
    await category({ name: 'Food' })

    await assertRefused(assert, 'name', /already has the name "food"/, () =>
      createCategory(ours, { name: 'food', kind: 'expense' })
    )
  })

  test('refuses an empty name and an unknown kind', async ({ assert }) => {
    await assertRefused(assert, 'name', /Enter the name/, () =>
      createCategory(ours, { name: '   ', kind: 'expense' })
    )
    await assertRefused(assert, 'kind', /income or expense/, () =>
      createCategory(ours, { name: 'X', kind: 'loan' as 'income' })
    )
  })

  test('a category with subcategories cannot be given a parent', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const housing = await category({ name: 'Housing' })
    await category({ name: 'Groceries', parentId: food.id })

    await assertRefused(assert, 'parentId', /has subcategories/, () =>
      updateCategory(ours, food.id, { name: 'Food', parentId: housing.id })
    )
  })

  test('a category cannot be its own parent', async ({ assert }) => {
    const food = await category({ name: 'Food' })

    await assertRefused(assert, 'parentId', /own parent/, () =>
      updateCategory(ours, food.id, { name: 'Food', parentId: food.id })
    )
  })

  test('a subcategory cannot become a parent (two levels, the other way)', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })
    const housing = await category({ name: 'Housing' })

    await assertRefused(assert, 'parentId', /Only top-level/, () =>
      updateCategory(ours, housing.id, { name: 'Housing', parentId: groceries.id })
    )
  })

  test('moves a category to the top and renames it, but never changes its kind', async ({
    assert,
  }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })

    const moved = await updateCategory(ours, groceries.id, { name: 'Shop', parentId: null })

    assert.equal(moved.name, 'Shop')
    assert.isNull(moved.parentId)
    assert.equal(moved.kind, 'expense')
  })

  test('refuses to change an archived or built-in category', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    await archiveCategory(ours, food.id)
    const builtIn = await Category.findByOrFail('systemKey', 'unrecorded_cash_income')

    await assertRefused(assert, 'category', /Restore this category/, () =>
      updateCategory(ours, food.id, { name: 'Food 2', parentId: null })
    )
    await assertRefused(assert, 'category', /Built-in/, () =>
      updateCategory(ours, builtIn.id, { name: 'Other', parentId: null })
    )
  })

  test('archiving a parent archives its active children in the same transaction', async ({
    assert,
  }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })
    const eating = await category({ name: 'Eating out', parentId: food.id })
    const earlier = new Date('2020-01-01T00:00:00Z')
    await Category.query().where('id', eating.id).update({ archived_at: earlier })

    await archiveCategory(ours, food.id)

    assert.isNotNull(await archivedAt(food.id))
    assert.isNotNull(await archivedAt(groceries.id))
    // Already archived children keep their own archive date
    assert.equal((await archivedAt(eating.id))!.toMillis(), earlier.getTime())
  })

  test('archiving a parent reports its active children in the overview', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    await category({ name: 'Groceries', parentId: food.id })
    await category({ name: 'Eating out', parentId: food.id })

    const rows = await categoryOverview(ours)
    const row = rows.find((item) => item.category.id === food.id)!

    assert.equal(row.activeChildren, 2)
    assert.isTrue(row.hasChildren)
    assert.isFalse(row.hasEntries)
  })

  test('refuses to archive a built-in category', async ({ assert }) => {
    const builtIn = await Category.findByOrFail('systemKey', 'bank_charges')

    await assertRefused(assert, 'category', /cannot be archived/, () =>
      archiveCategory(ours, builtIn.id)
    )
  })

  test('refuses to restore a subcategory while its parent is archived', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })
    await archiveCategory(ours, food.id)

    await assertRefused(assert, 'category', /Restore "Food" first/, () =>
      restoreCategory(ours, groceries.id)
    )
    assert.isNotNull(await archivedAt(groceries.id))
  })

  test('restoring a parent restores only the parent', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })
    await archiveCategory(ours, food.id)

    await restoreCategory(ours, food.id)

    assert.isNull(await archivedAt(food.id))
    assert.isNotNull(await archivedAt(groceries.id))
  })

  test('restoring a subcategory whose parent is active', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })
    await archiveCategory(ours, groceries.id)

    await restoreCategory(ours, groceries.id)

    assert.isNull(await archivedAt(groceries.id))
  })

  test('refuses a restore that would reuse an active name', async ({ assert }) => {
    const old = await category({ name: 'Fuel' })
    await archiveCategory(ours, old.id)
    await category({ name: 'Fuel' })

    await assertRefused(assert, 'category', /Rename that one first/, () =>
      restoreCategory(ours, old.id)
    )
  })

  test('deletes an unused category without children', async ({ assert }) => {
    const spare = await category({ name: 'Spare' })

    await deleteCategory(ours, spare.id)

    assert.isNull(await Category.find(spare.id))
  })

  test('refuses to delete a category with entries', async ({ assert }) => {
    const person = await createPerson()
    const account = await createAccount({ openingBalance: 10_000 })
    await giveAccess(account, person, { spend: true })
    const used = await category({ name: 'Used' })
    await createEntry(
      {
        type: 'expense',
        amount: 100,
        date: today(),
        note: null,
        fromAccountId: account.id,
        categoryId: used.id,
      },
      memberFor(person)
    )

    await assertRefused(assert, 'category', /only be archived/, () => deleteCategory(ours, used.id))
    assert.lengthOf(await Transaction.all(), 1)
  })

  test('refuses to delete a category with archived children', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })
    await archiveCategory(ours, groceries.id)

    await assertRefused(assert, 'category', /Delete its subcategories first/, () =>
      deleteCategory(ours, food.id)
    )
  })

  test('refuses to delete a built-in category', async ({ assert }) => {
    const builtIn = await Category.findByOrFail('systemKey', 'bank_charges')

    await assertRefused(assert, 'category', /cannot be deleted/, () =>
      deleteCategory(ours, builtIn.id)
    )
  })

  test('the overview flags entries and children and names the parent', async ({ assert }) => {
    const food = await category({ name: 'Food' })
    const groceries = await category({ name: 'Groceries', parentId: food.id })
    const person = await createPerson()
    const account = await createAccount({ openingBalance: 10_000 })
    await giveAccess(account, person, { spend: true })
    await createEntry(
      {
        type: 'expense',
        amount: 100,
        date: today(),
        note: null,
        fromAccountId: account.id,
        categoryId: groceries.id,
      },
      memberFor(person)
    )

    const rows = await categoryOverview(ours)
    const find = (id: number) => rows.find((row) => row.category.id === id)!

    assert.deepInclude(find(food.id), { parentName: null, hasEntries: false, hasChildren: true })
    assert.deepInclude(find(groceries.id), {
      parentName: 'Food',
      hasEntries: true,
      hasChildren: false,
    })
  })

  test('the starter set adds the common categories once', async ({ assert }) => {
    const added = await addStarterCategories(ours)

    const expected = STARTER_EXPENSE.reduce(
      (sum, parent) => sum + 1 + (parent.children?.length ?? 0),
      0
    )
    assert.equal(added, expected + STARTER_INCOME.length)
    assert.lengthOf(await Category.query().whereNotNull('parent_id'), 9)
    const food = await Category.findByOrFail('name', 'Food')
    assert.equal(food.kind, 'expense')
    assert.isNull(food.parentId)

    await assertRefused(assert, 'category', /already exist/, () => addStarterCategories(ours))
  })

  test('the starter set is refused when a custom category exists', async ({ assert }) => {
    await category({ name: 'My own' })

    await assertRefused(assert, 'category', /already exist/, () => addStarterCategories(ours))
    assert.lengthOf(await Category.query().whereNull('system_key'), 1)
  })
})

/**
 * These use real commits, so they run outside the global transaction. They
 * remove what they add.
 */
test.group('Category service, concurrent writes', (group) => {
  let made: number[] = []

  group.setup(async () => {
    const person = await createPerson()
    ours = memberFor(person)

    return async () => {
      // Children first, because a parent cannot be removed while a child exists
      await Category.query().whereIn('id', made).whereNotNull('parent_id').delete()
      await Category.query().whereIn('id', made).delete()
      await removePeople(person.id)
    }
  })

  test('moving A under B while B moves under C never makes three levels', async ({ assert }) => {
    for (let round = 0; round < 6; round++) {
      const [a, b, c] = [
        await createCategory(ours, { name: `A ${round}-${Date.now()}`, kind: 'expense' }),
        await createCategory(ours, { name: `B ${round}-${Date.now()}`, kind: 'expense' }),
        await createCategory(ours, { name: `C ${round}-${Date.now()}`, kind: 'expense' }),
      ]
      made.push(a.id, b.id, c.id)

      const results = await Promise.allSettled([
        updateCategory(ours, a.id, { name: a.name, parentId: b.id }),
        updateCategory(ours, b.id, { name: b.name, parentId: c.id }),
      ])

      // Whichever runs second sees the first one's commit and is refused
      const refused = results.filter((result) => result.status === 'rejected')
      assert.lengthOf(refused, 1)
      assert.instanceOf((refused[0] as PromiseRejectedResult).reason, CategoryException)
      assert.equal(await deepest(), 0)
    }
  })

  test('archiving waits for a subcategory being added, and then archives it too', async ({
    assert,
  }) => {
    const parent = await createCategory(ours, { name: `P ${Date.now()}`, kind: 'expense' })
    made.push(parent.id)

    // What "createCategory" does under a parent, held open before its commit
    const client = await db.transaction()
    await Category.query({ client }).where('id', parent.id).forUpdate().firstOrFail()
    const child = await Category.create(
      { householdId: ours.householdId, name: 'Late', kind: 'expense', parentId: parent.id },
      { client }
    )
    made.push(child.id)

    const archiving = archiveCategory(ours, parent.id)
    let waiting = false
    for (let i = 0; i < 200 && !waiting; i++) {
      const { rows } = await db.rawQuery(
        `select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`
      )
      waiting = rows.length > 0
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await client.commit()
    await archiving

    assert.isTrue(waiting)
    await child.refresh()
    assert.isNotNull(child.archivedAt)
  })
})
