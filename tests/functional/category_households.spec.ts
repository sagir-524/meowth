import Category from '#models/category'
import CategoryLimit from '#models/category_limit'
import Budget from '#models/budget'
import Transaction from '#models/transaction'
import ScheduledItem from '#models/scheduled_item'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { archiveCategory } from '#services/planning/category_service'
import { setDefaultLimit, setMonthLimit } from '#services/planning/budget_service'
import { currentMonth, today } from '#utils/dates'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createOtherHousehold, createPerson } from '#tests/helpers/households'
import { createAccount, createCategory } from '#tests/helpers/ledger'

/** Someone signed in, and a category of a household that is not theirs */
async function signedInBesideAnother() {
  const person = await createPerson()
  const { household } = await createOtherHousehold()
  const secret = await createCategory({ name: 'Secret', householdId: household.id })
  const theirs = { householdId: household.id }
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return { visit, person, secret, theirs }
}

/** The errors or toast of the page that a refused request leads back to */
async function after(visit: Browser, path: string) {
  const { props, flash } = await inertiaPage(visit, path)

  return { errors: props.errors, error: flash?.error }
}

test.group('Categories of another household, over HTTP', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('are on no page', async ({ assert }) => {
    const { visit } = await signedInBesideAnother()

    for (const path of ['/categories', '/budgets', '/transactions', '/reports', '/dashboard']) {
      const page = await inertiaPage(visit, path)
      assert.notInclude(JSON.stringify(page), 'Secret', path)
    }
  })

  test('cannot be changed: {method} /categories/:id{path}')
    .with([
      { method: 'PUT', path: '' },
      { method: 'DELETE', path: '' },
      { method: 'POST', path: '/archive' },
      { method: 'POST', path: '/restore' },
    ])
    .run(async ({ assert }, { method, path }) => {
      const { visit, secret, theirs } = await signedInBesideAnother()
      if (path === '/restore') await archiveCategory(theirs, secret.id)
      const before = await Category.findOrFail(secret.id)

      const response = await visit(
        `/categories/${secret.id}${path}`,
        { name: 'Mine', parentId: '' },
        method
      )

      assert.equal(response.status, 404)
      const now = await Category.findOrFail(secret.id)
      assert.deepEqual(now.serialize(), before.serialize())
    })

  test('cannot be a parent', async ({ assert }) => {
    const { visit, secret } = await signedInBesideAnother()

    await visit('/categories', { name: 'Sub', kind: 'expense', parentId: String(secret.id) })

    const { errors } = await after(visit, '/categories')
    assert.deepEqual(errors, { parentId: 'This category does not exist' })
    assert.isNull(await Category.findBy('name', 'Sub'))
  })

  test('cannot be given or lose a limit', async ({ assert }) => {
    const { visit, secret, theirs } = await signedInBesideAnother()
    const month = currentMonth()
    await setDefaultLimit(theirs, secret.id, 5_000)
    await setMonthLimit(theirs, secret.id, month, 6_000)
    const path = `/budgets/categories/${secret.id}`

    for (const scope of ['every', 'month']) {
      await visit(`${path}/limit`, { scope, month, amount: '1' }, 'PUT', '/budgets')
      const { errors } = await after(visit, '/budgets')
      assert.equal(errors.categoryId, 'This category does not exist')
    }
    for (const [method, url] of [
      ['DELETE', `${path}/default`],
      ['POST', `${path}/months/${month}/none`],
      ['DELETE', `${path}/months/${month}`],
    ]) {
      await visit(url, {}, method, '/budgets')
      const { error } = await after(visit, '/budgets')
      assert.equal(error, 'This category does not exist')
    }

    const limits = await CategoryLimit.all()
    const overrides = await Budget.all()
    assert.deepEqual(
      [...limits, ...overrides].map((row) => row.amount),
      [5_000, 6_000]
    )
  })

  test('take no entry or scheduled cost', async ({ assert }) => {
    const { visit, person, secret } = await signedInBesideAnother()
    const cash = await createAccount({ type: 'cash', userId: person.id })

    await visit('/transactions', {
      type: 'expense',
      amount: '10',
      date: today(),
      fromAccountId: String(cash.id),
      categoryId: String(secret.id),
    })
    const entry = await after(visit, '/transactions')
    await visit('/scheduled', {
      name: 'Rent',
      amount: '10',
      categoryId: String(secret.id),
      frequency: 'monthly',
      nextDueOn: today(),
    })
    const item = await after(visit, '/scheduled')

    assert.equal(entry.errors.categoryId, 'This category does not exist')
    assert.equal(item.errors.categoryId, 'This category does not exist')
    assert.lengthOf(await Transaction.all(), 0)
    assert.lengthOf(await ScheduledItem.all(), 0)
  })
})
