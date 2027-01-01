import Category from '#models/category'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { archiveCategory } from '#services/planning/category_service'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createAccount, createCategory, createPerson, insertEntry } from '#tests/helpers/ledger'
import { queriesOf } from '#tests/helpers/queries'
import { inDefaultHousehold } from '#tests/helpers/households'
import type { HouseholdRef } from '#services/members/member'

/** The household that "createCategory" and "createPerson" use. Set before each test. */
let ours: HouseholdRef

async function inOurHousehold() {
  ours = await inDefaultHousehold()
}

type Row = {
  id: number
  name: string
  kind: 'income' | 'expense'
  parentId: number | null
  builtIn: boolean
  archived: boolean
}

async function signedIn() {
  const person = await createPerson()
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return { visit, person }
}

async function categoriesPage(visit: Browser) {
  const page = await inertiaPage(visit, '/categories')

  return {
    ...page,
    categories: page.props.categories as Row[],
  }
}

async function assertSaved(assert: import('@japa/assert').Assert, visit: Browser, message: string) {
  const { flash, props } = await categoriesPage(visit)
  assert.deepEqual(props.errors, {})
  assert.equal(flash?.success, message)
}

async function flashError(visit: Browser) {
  const { flash } = await categoriesPage(visit)
  return flash?.error
}

async function errorsAfter(visit: Browser) {
  const { props } = await categoriesPage(visit)
  return props.errors
}

test.group('Categories, signed out', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('sends {method} {path} to the login page and changes nothing')
    .with([
      { method: 'GET', path: '' },
      { method: 'POST', path: '' },
      { method: 'PUT', path: '/:id' },
      { method: 'DELETE', path: '/:id' },
      { method: 'POST', path: '/:id/archive' },
      { method: 'POST', path: '/:id/restore' },
      { method: 'POST', path: '/starter' },
    ])
    .run(async ({ assert }, { method, path }) => {
      const food = await createCategory({ name: 'Untouched' })
      const visit = browser()
      await visit('/login')

      const response = await visit(
        `/categories${path.replace(':id', String(food.id))}`,
        method === 'GET' ? undefined : { name: 'Changed', kind: 'expense', parentId: '' },
        method
      )

      assert.equal(response.headers.get('location'), '/login')
      await food.refresh()
      assert.equal(food.name, 'Untouched')
      assert.isNull(food.archivedAt)
      assert.isNull(await Category.findBy('name', 'Changed'))
    })
})

test.group('Categories', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('lists the categories with built-in and parent details', async ({ assert }) => {
    const { visit } = await signedIn()
    const food = await createCategory({ name: 'Food' })
    await createCategory({ name: 'Groceries', parentId: food.id })

    const page = await categoriesPage(visit)

    assert.equal(page.component, 'categories/index')
    const names = page.categories.map((row) => row.name)
    assert.include(names, 'Bank charges')
    assert.include(names, 'Groceries')
    assert.equal(page.categories.find((row) => row.name === 'Bank charges')!.builtIn, true)
  })

  test('adds a main category and a subcategory', async ({ assert }) => {
    const { visit } = await signedIn()
    const food = await createCategory({ name: 'Food' })

    await visit('/categories', { name: 'Housing', kind: 'expense', parentId: '' })
    await assertSaved(assert, visit, 'Added "Housing"')

    await visit('/categories', { name: 'Rent', kind: 'expense', parentId: String(food.id) })
    await assertSaved(assert, visit, 'Added "Rent"')
    const rent = await Category.findByOrFail('name', 'Rent')
    assert.equal(rent.parentId, food.id)
  })

  test('shows errors on the fields of a new category', async ({ assert }) => {
    const { visit } = await signedIn()
    const income = await createCategory({ name: 'Salary', kind: 'income' })
    await createCategory({ name: 'Taken' })

    await visit('/categories', { name: '', kind: 'expense', parentId: '' })
    assert.deepEqual(await errorsAfter(visit), { name: 'Enter the name' })

    await visit('/categories', { name: 'Taken', kind: 'expense', parentId: '' })
    assert.deepEqual(await errorsAfter(visit), {
      name: 'Another category here already has the name "Taken"',
    })

    await visit('/categories', { name: 'Bonus', kind: 'expense', parentId: String(income.id) })
    assert.deepEqual(await errorsAfter(visit), { parentId: 'The parent must be of the same kind' })

    await visit('/categories', { name: 'Bonus', kind: 'loan', parentId: '' })
    assert.property(await errorsAfter(visit), 'kind')

    assert.lengthOf(await Category.query().where('name', 'Bonus'), 0)
  })

  test('changes a category and moves it under a parent', async ({ assert }) => {
    const { visit } = await signedIn()
    const food = await createCategory({ name: 'Food' })
    const housing = await createCategory({ name: 'Housing' })

    await visit(`/categories/${housing.id}`, { name: 'Home', parentId: String(food.id) }, 'PUT')

    await assertSaved(assert, visit, 'Saved "Home"')
    await housing.refresh()
    assert.deepEqual([housing.name, housing.parentId], ['Home', food.id])
  })

  test('shows an error for a parent that is not allowed', async ({ assert }) => {
    const { visit } = await signedIn()
    const food = await createCategory({ name: 'Food' })
    const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
    const housing = await createCategory({ name: 'Housing' })

    await visit(
      `/categories/${housing.id}`,
      { name: 'Housing', parentId: String(groceries.id) },
      'PUT'
    )
    assert.deepEqual(await errorsAfter(visit), {
      parentId: 'Only top-level categories can be parents',
    })

    await visit(`/categories/${food.id}`, { name: 'Food', parentId: String(housing.id) }, 'PUT')
    assert.deepEqual(await errorsAfter(visit), {
      parentId: 'This category has subcategories, so it cannot be moved under another one',
    })
  })

  test('answers 404 for an unknown category id', async ({ assert }) => {
    const { visit } = await signedIn()

    const put = await visit('/categories/999999', { name: 'X', parentId: '' }, 'PUT')
    const archive = await visit('/categories/999999/archive', {})
    const destroy = await visit('/categories/999999', {}, 'DELETE')

    assert.equal(put.status, 404)
    assert.equal(archive.status, 404)
    assert.equal(destroy.status, 404)
  })

  test('archives, restores and deletes a category', async ({ assert }) => {
    const { visit } = await signedIn()
    const food = await createCategory({ name: 'Food' })
    const groceries = await createCategory({ name: 'Groceries', parentId: food.id })

    await visit(`/categories/${food.id}/archive`, {})
    await assertSaved(assert, visit, 'Archived "Food"')
    await groceries.refresh()
    assert.isNotNull(groceries.archivedAt)

    await visit(`/categories/${groceries.id}/restore`, {})
    const { flash } = await categoriesPage(visit)
    assert.equal(flash?.error, 'Restore "Food" first')

    await visit(`/categories/${food.id}/restore`, {})
    await assertSaved(assert, visit, 'Restored "Food"')

    await visit(`/categories/${groceries.id}`, {}, 'DELETE')
    await assertSaved(assert, visit, 'Deleted "Groceries"')
    assert.isNull(await Category.find(groceries.id))
  })

  test('refuses to archive or delete a built-in category', async ({ assert }) => {
    const { visit } = await signedIn()
    const builtIn = await Category.findByOrFail('systemKey', 'bank_charges')

    await visit(`/categories/${builtIn.id}/archive`, {})
    assert.equal(await flashError(visit), 'Built-in categories cannot be archived')

    await visit(`/categories/${builtIn.id}`, {}, 'DELETE')
    assert.equal(await flashError(visit), 'Built-in categories cannot be deleted')
    await builtIn.refresh()
    assert.isNull(builtIn.archivedAt)
  })

  test('adds the starter set once and refuses the second time', async ({ assert }) => {
    const { visit } = await signedIn()

    await visit('/categories/starter', {})
    const first = await categoriesPage(visit)
    assert.match(first.flash?.success ?? '', /^Added \d+ starter categories$/)
    assert.isTrue(first.categories.some((row) => row.name === 'Groceries' && row.parentId !== null))

    await visit('/categories/starter', {})
    const second = await categoriesPage(visit)
    assert.equal(
      second.flash?.error,
      'Categories already exist, so the starter set cannot be added'
    )
    assert.lengthOf(
      second.categories.filter((row) => row.name === 'Food'),
      1
    )
  })

  test('archive keeps an archived category out of the active list', async ({ assert }) => {
    const { visit } = await signedIn()
    const spare = await createCategory({ name: 'Spare' })
    await archiveCategory(ours, spare.id)

    const { categories } = await categoriesPage(visit)

    assert.isTrue(categories.find((row) => row.id === spare.id)!.archived)
  })
})

/** Of the whole page, with the session, the shared props and everything on it */
const MOST_QUERIES = 6

test.group('Categories, the number of queries', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('needs no more of them for a household with more in it', async ({ assert }) => {
    const { visit, person } = await signedIn()
    const { id: fromAccountId } = await createAccount({ userId: person.id })
    const add = async (name: string) => {
      const { id: parentId } = await createCategory({ name })
      const { id: categoryId } = await createCategory({ name: `${name} part`, parentId })
      await insertEntry({
        ...{ type: 'expense', amount: 900, date: '2026-01-01' },
        ...{ fromAccountId, categoryId, createdBy: person.id },
      })
    }
    const count = async () => {
      let rows: Row[] = []
      const queries = await queriesOf(
        async () => ({ categories: rows } = await categoriesPage(visit))
      )
      return { queries, rows }
    }

    await add('First')
    const before = await count()
    for (const name of ['Second', 'Third']) await add(name)
    const after = await count()

    assert.lengthOf(after.rows, before.rows.length + 4)
    assert.equal(after.queries.length, before.queries.length)
    // Each is a trip to the database. Before raising this, see if one can go
    assert.isAtMost(after.queries.length, MOST_QUERIES, after.queries.join('\n@@'))
  })
})
