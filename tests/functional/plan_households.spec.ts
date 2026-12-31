import Loan from '#models/loan'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { addDays, today } from '#utils/dates'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { createScheduledItem } from '#services/planning/scheduled_item_service'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createOtherHousehold, createPerson, enter, memberFor } from '#tests/helpers/households'
import { createAccount, createCategory, giveAccess } from '#tests/helpers/ledger'

/** Scheduled costs and loans of two households, over HTTP */

const TODAY = today()

/**
 * Someone signed in at "Home", beside a household of strangers whose every name
 * has "Secret" in it
 */
async function signedInBesideAnother() {
  const person = await createPerson()
  const { household, owner } = await createOtherHousehold('Secret household')
  await owner.merge({ fullName: 'Secret owner' }).save()
  const theirs = memberFor(owner)
  const cash = await createAccount({ name: 'Purse', type: 'cash', userId: person.id })
  const food = await createCategory({ name: 'Food' })
  const secretCash = await createAccount({
    name: 'Secret cash',
    userId: owner.id,
    openingBalance: 5_000_000,
  })
  const secretFood = await createCategory({ name: 'Secret food', householdId: household.id })

  const item = await createScheduledItem(
    {
      name: 'Secret rent',
      amount: 1_234_567,
      categoryId: secretFood.id,
      accountId: secretCash.id,
      frequency: 'monthly',
      nextDueOn: TODAY,
      note: null,
    },
    theirs
  )
  const terms = {
    person: 'Secret friend',
    direction: 'lent' as const,
    amount: 7_654_321,
    date: TODAY,
    dueOn: null,
    note: 'Secret note',
  }
  const { loan } = await createLoan(
    { ...terms, accountId: secretCash.id, predatesApp: false },
    theirs
  )
  const { loan: oldLoan } = await createLoan(
    { ...terms, direction: 'borrowed', accountId: null, predatesApp: true },
    theirs
  )

  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return { visit, person, household, theirs, cash, food, secretCash, item, loan, oldLoan }
}

const itemForm = (accountId: number, categoryId: number) => ({
  name: 'Mine',
  amount: '1',
  categoryId: String(categoryId),
  accountId: String(accountId),
  frequency: 'monthly',
  nextDueOn: TODAY,
})

/** The errors or toast of the page that a refused request leads back to */
async function after(visit: Browser, path: string) {
  const { props, flash } = await inertiaPage(visit, path)

  return { errors: props.errors, error: flash?.error }
}

test.group('Scheduled costs and loans of another household, over HTTP', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('are on no page and in no total', async ({ assert }) => {
    const { visit } = await signedInBesideAnother()

    for (const path of ['/scheduled', '/loans', '/dashboard', '/accounts', '/transactions']) {
      const { props } = await inertiaPage(visit, path)
      const text = JSON.stringify(props)
      for (const secret of ['Secret', '1234567', '7654321']) {
        assert.notInclude(text, secret, path)
      }
    }

    const scheduled = await inertiaPage(visit, '/scheduled')
    assert.deepEqual([scheduled.props.items, scheduled.props.upcoming], [[], []])
    const loans = await inertiaPage(visit, '/loans')
    assert.deepEqual(loans.props.loans, [])
    assert.deepEqual(loans.props.totals, { owedToUs: 0, owedByUs: 0 })
    const { props } = await inertiaPage(visit, '/dashboard')
    assert.include(props.safe as object, { scheduled: 0, result: 0 })
    assert.deepEqual(props.coming, [])
  })

  test('a cost of theirs answers as one that is gone', async ({ assert }) => {
    const { visit, cash, food, item } = await signedInBesideAnother()
    await item.refresh()
    const before = item.serialize()
    const body = {
      ...itemForm(cash.id, food.id),
      dueOn: TODAY,
      date: TODAY,
      fromAccountId: String(cash.id),
    }
    const attempt = async (id: number, method: string, path = '') => {
      const url = `/scheduled/${id}${path}`
      const response = await visit(url, body, method, '/scheduled')
      return { status: response.status, ...(await after(visit, '/scheduled')) }
    }
    const message = 'This scheduled cost no longer exists'

    for (const [method, path, expected] of [
      ['PUT', '', { errors: { item: message } }],
      ['POST', '/pay', { errors: { item: message } }],
      ['DELETE', '', { error: message }],
    ] as const) {
      const answer = await attempt(item.id, method, path)
      assert.deepInclude(answer, expected, method)
      assert.deepEqual(answer, await attempt(2_000_000_000, method, path))
    }

    const saved = await ScheduledItem.findOrFail(item.id)
    assert.deepEqual(saved.serialize(), before)
    // Only what they lent
    assert.lengthOf(await Transaction.all(), 1)
  })

  test('a loan of theirs gives a 404, also one without entries', async ({ assert }) => {
    const { visit, cash, theirs, secretCash, loan, oldLoan } = await signedInBesideAnother()
    const input = { amount: 100, date: TODAY, accountId: secretCash.id, note: null }
    const entry = await addRepayment(loan.id, input, theirs)
    const body = {
      person: 'Mine',
      direction: 'lent',
      amount: '1',
      date: TODAY,
      accountId: String(cash.id),
    }

    for (const id of [loan.id, oldLoan.id, 2_000_000_000]) {
      for (const [method, path] of [
        ['GET', ''],
        ['PUT', ''],
        ['DELETE', ''],
        ['POST', '/repayments'],
        ['PUT', `/repayments/${entry.id}`],
        ['DELETE', `/repayments/${entry.id}`],
      ]) {
        const url = `/loans/${id}${path}`
        const response = await visit(url, method === 'GET' ? undefined : body, method)
        assert.equal(response.status, 404, `${method} ${url}`)
        assert.notInclude(await response.text(), 'Secret')
      }
    }

    const loans = await Loan.query().orderBy('id')
    assert.deepEqual(
      loans.map((row) => row.person),
      ['Secret friend', 'Secret friend']
    )
    assert.lengthOf(await Transaction.all(), 2)
  })

  test('neither a cost nor a loan takes their account or category', async ({ assert }) => {
    const { visit, cash, food, secretCash, item } = await signedInBesideAnother()

    await visit('/scheduled', itemForm(secretCash.id, food.id))
    const account = await after(visit, '/scheduled')
    await visit('/scheduled', itemForm(cash.id, item.categoryId))
    const category = await after(visit, '/scheduled')
    await visit('/loans', {
      person: 'Mine',
      direction: 'lent',
      amount: '1',
      date: TODAY,
      accountId: String(secretCash.id),
    })
    const loan = await after(visit, '/loans')

    assert.deepEqual(account.errors, { accountId: 'This account does not exist' })
    assert.deepEqual(category.errors, { categoryId: 'This category does not exist' })
    assert.deepEqual(loan.errors, { accountId: 'This account does not exist' })
    assert.lengthOf(await ScheduledItem.all(), 1)
    assert.lengthOf(await Loan.all(), 2)
  })

  test('someone in both sees and pays only what is in the open one', async ({ assert }) => {
    const { visit, person, household, cash, food, item, loan, secretCash } =
      await signedInBesideAnother()
    const own = await createScheduledItem(
      {
        name: 'Milk',
        amount: 500,
        categoryId: food.id,
        accountId: cash.id,
        frequency: 'once',
        nextDueOn: addDays(TODAY, -1),
        note: null,
      },
      memberFor(person)
    )
    const pay = (id: number, dueOn: string) =>
      visit(
        `/scheduled/${id}/pay`,
        { dueOn, amount: '5', date: TODAY, fromAccountId: String(cash.id) },
        'POST',
        '/scheduled'
      )
    // Also opens it
    await enter(person, household)
    await giveAccess(secretCash, person, { view: true })

    const page = await inertiaPage(visit, '/scheduled')
    const items = page.props.items as { name: string; account: { owner: string } }[]
    assert.deepEqual(
      items.map(({ name, account }) => [name, account.owner]),
      [['Secret rent', 'Secret owner']]
    )
    const { props } = await inertiaPage(visit, '/loans')
    // Not the one from before the app, which is only for whoever added it
    assert.deepEqual(props.totals, { owedToUs: 7_654_321, owedByUs: 0 })
    assert.lengthOf(props.loans as object[], 1)

    await pay(own.id, own.nextDueOn!)
    const refusal = await after(visit, '/scheduled')
    assert.deepEqual(refusal.errors, { item: 'This scheduled cost no longer exists' })
    await pay(item.id, TODAY)
    await visit(`/loans/${loan.id}/repayments`, {
      amount: '10',
      date: TODAY,
      accountId: String(cash.id),
    })

    const mine = await Transaction.query().where('createdBy', person.id).orderBy('id')
    assert.deepEqual(
      mine.map((entry) => [entry.type, entry.amount, entry.householdId]),
      [
        ['expense', 500, household.id],
        ['loan', 1_000, household.id],
      ]
    )
    await own.refresh()
    assert.equal(own.nextDueOn, addDays(TODAY, -1))
  })
})
