import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import type User from '#models/user'
import { addDays, today } from '#utils/dates'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { queriesOf } from '#tests/helpers/queries'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
  waitForLocks,
} from '#tests/helpers/ledger'
import { createEntry } from '#services/ledger/ledger_service'
import { household, itemInput, removeAll, type Home } from '#tests/helpers/scheduled'
import {
  createScheduledItem,
  type ScheduledItemInput,
} from '#services/planning/scheduled_item_service'
import { memberFor } from '#tests/helpers/households'

/** The pages use the real date, so due dates here are counted from it */
const TODAY = today()

type Item = {
  id: number
  name: string
  amount: number
  nextDueOn: string | null
  account: { id: number; archived: boolean } | null
  category: { id: number; archived: boolean }
}
/** Of the whole page, with the session, the shared props and everything on it */
const MOST_QUERIES = 11

type Row = { kind: string; name: string; dueOn: string; amount: number; payable?: boolean }

async function signIn(person: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return visit
}

async function signedIn() {
  const home = await household()
  const visit = await signIn(home.person)

  return { home, visit }
}

async function scheduledPage(visit: Browser) {
  const page = await inertiaPage(visit, '/scheduled')

  return {
    ...page,
    items: page.props.items as Item[],
    upcoming: page.props.upcoming as Row[],
  }
}

const add = (home: Home, fields: Partial<ScheduledItemInput> = {}) =>
  createScheduledItem(itemInput(home, { nextDueOn: TODAY, ...fields }), memberFor(home.person))

const form = (home: Home, fields: Record<string, string> = {}) => ({
  name: 'Internet',
  amount: '1,200.50',
  categoryId: String(home.housing.id),
  accountId: String(home.bank.id),
  frequency: 'monthly',
  nextDueOn: TODAY,
  note: '',
  ...fields,
})

const payForm = (home: Home, dueOn: string, fields: Record<string, string> = {}) => ({
  dueOn,
  amount: '150',
  date: TODAY,
  fromAccountId: String(home.bank.id),
  ...fields,
})

const expenses = async () => {
  const rows = await Transaction.query().where('type', 'expense')
  return rows.map((row) => row.amount)
}

test.group('Scheduled, signed out', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('sends {method} {path} to the login page and changes nothing')
    .with([
      { method: 'GET', path: '' },
      { method: 'POST', path: '' },
      { method: 'PUT', path: '/:id' },
      { method: 'DELETE', path: '/:id' },
      { method: 'POST', path: '/:id/pay' },
    ])
    .run(async ({ assert }, { method, path }) => {
      const home = await household()
      const item = await add(home)
      const visit = browser()
      await visit('/login')

      const response = await visit(
        `/scheduled${path.replace(':id', String(item.id))}`,
        method === 'GET' ? undefined : { ...form(home), ...payForm(home, TODAY) },
        method
      )

      assert.equal(response.headers.get('location'), '/login')
      assert.lengthOf(await ScheduledItem.all(), 1)
      assert.deepEqual(await expenses(), [])
    })
})

test.group('Scheduled', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('has the costs and what is due in the next 30 days', async ({ assert }) => {
    const { home, visit } = await signedIn()
    await add(home, { name: 'Late', frequency: 'once', nextDueOn: addDays(TODAY, -2) })
    await add(home, { name: 'Soon', frequency: 'once', nextDueOn: addDays(TODAY, 30) })
    await add(home, { name: 'Later', frequency: 'once', nextDueOn: addDays(TODAY, 31) })

    const page = await scheduledPage(visit)

    assert.equal(page.component, 'scheduled/index')
    assert.equal(page.props.today, TODAY)
    assert.deepEqual(
      page.items.map((item) => item.name),
      ['Late', 'Soon', 'Later']
    )
    assert.deepEqual(
      page.upcoming.map((row) => [row.name, row.payable]),
      [
        ['Late', true],
        ['Soon', true],
      ]
    )
  })

  test('needs no more queries for a household with more in it', async ({ assert }) => {
    const { home, visit } = await signedIn()
    /** A cost for someone else, from their card, in a category of its own, and the card's bill */
    const grow = async (name: string) => {
      const other = await createPerson({ fullName: name })
      const card = await createAccount({ ...cardFields, name, userId: other.id })
      await giveAccess(card, home.person, { view: true, spend: true })
      const parent = await createCategory({ name: `${name} costs` })
      const category = await createCategory({ name, parentId: parent.id })
      const details = { categoryId: category.id, personalForId: other.id }
      await createEntry(
        {
          ...{ type: 'expense', amount: 900, date: addDays(TODAY, -40), note: null },
          ...{ ...details, fromAccountId: card.id },
        },
        memberFor(other)
      )
      await add(home, { ...details, name, accountId: card.id })
    }
    const count = async () => {
      let page!: Awaited<ReturnType<typeof scheduledPage>>
      const queries = await queriesOf(async () => (page = await scheduledPage(visit)))
      return { queries, page }
    }

    await grow('First')
    const before = await count()
    for (const name of ['Second', 'Third', 'Fourth']) await grow(name)
    const after = await count()

    assert.isAbove(after.page.items.length, before.page.items.length)
    assert.isAbove(after.page.upcoming.length, before.page.upcoming.length)
    assert.equal(after.queries.length, before.queries.length)
    // Each is a trip to the database. Before raising this, see if one can go
    assert.isAtMost(after.queries.length, MOST_QUERIES, after.queries.join('\n'))
  })

  test('adds, changes and deletes a cost', async ({ assert }) => {
    const { home, visit } = await signedIn()

    const response = await visit('/scheduled', form(home))
    assert.equal(response.headers.get('location'), '/scheduled')

    const item = await ScheduledItem.firstOrFail()
    assert.deepInclude(
      { amount: item.amount, account: item.accountId, note: item.note, due: item.nextDueOn },
      { amount: 120_050, account: home.bank.id, note: null, due: TODAY }
    )

    await visit(
      `/scheduled/${item.id}`,
      form(home, { name: 'Fibre', accountId: '', amount: '9' }),
      'PUT',
      '/scheduled'
    )
    await item.refresh()
    assert.deepEqual([item.name, item.amount, item.accountId], ['Fibre', 900, null])

    await visit(`/scheduled/${item.id}`, {}, 'DELETE', '/scheduled')
    const { flash } = await scheduledPage(visit)
    assert.equal(flash?.success, 'Deleted "Fibre"')
    assert.lengthOf(await ScheduledItem.all(), 0)
  })

  test('shows {field}: {message}')
    .with([
      { field: 'name', value: '', message: 'Enter the name' },
      { field: 'amount', value: '0', message: 'Enter an amount greater than zero' },
      { field: 'categoryId', value: '', message: 'Choose a category' },
      { field: 'accountId', value: '999999', message: 'This account does not exist' },
      { field: 'frequency', value: 'daily', message: 'Choose how often it is due' },
      { field: 'nextDueOn', value: '', message: 'Enter the next due date' },
    ])
    .run(async ({ assert }, { field, value, message }) => {
      const { home, visit } = await signedIn()

      await visit('/scheduled', form(home, { [field]: value }))

      const { props } = await scheduledPage(visit)
      assert.equal(props.errors[field], message)
      assert.lengthOf(await ScheduledItem.all(), 0)
    })

  test('keeps a paid one-off paid when its date is left empty', async ({ assert }) => {
    const { home, visit } = await signedIn()
    const item = await add(home, { frequency: 'once' })
    await visit(`/scheduled/${item.id}/pay`, payForm(home, TODAY), 'POST', '/scheduled')

    await visit(
      `/scheduled/${item.id}`,
      form(home, { frequency: 'once', nextDueOn: '', name: 'Renamed' }),
      'PUT',
      '/scheduled'
    )

    const { items, upcoming } = await scheduledPage(visit)
    assert.deepEqual([items[0].name, items[0].nextDueOn], ['Renamed', null])
    assert.deepEqual(upcoming, [])
  })

  test('records one expense, however often it is pressed', async ({ assert }) => {
    const { home, visit } = await signedIn()
    const item = await add(home)
    const pay = () => visit(`/scheduled/${item.id}/pay`, payForm(home, TODAY), 'POST', '/scheduled')

    await pay()
    const first = await scheduledPage(visit)
    assert.equal(
      first.flash?.success,
      'Added expense of ৳150.00. Deleting it makes the cost due again'
    )

    await pay()
    const second = await scheduledPage(visit)
    assert.equal(second.flash?.success, 'This was already recorded. No new expense was added')
    assert.deepEqual(await expenses(), [15_000])
  })

  test('refuses a date that is not the next one', async ({ assert }) => {
    const { home, visit } = await signedIn()
    const item = await add(home, { nextDueOn: addDays(TODAY, -40) })

    await visit(`/scheduled/${item.id}/pay`, payForm(home, TODAY), 'POST', '/scheduled')

    const { props } = await scheduledPage(visit)
    assert.equal(
      props.errors.dueOn,
      '"Rent" is not next due on this date. Reload the page and try again'
    )
    assert.deepEqual(await expenses(), [])
  })

  test('shows what is wrong with a payment', async ({ assert }) => {
    const { home, visit } = await signedIn()
    const item = await add(home)
    const pay = async (fields: Record<string, string>) => {
      const path = `/scheduled/${item.id}/pay`
      await visit(path, payForm(home, TODAY, fields), 'POST', '/scheduled')
      const { props } = await scheduledPage(visit)
      return props.errors
    }

    assert.property(await pay({ amount: '0' }), 'amount')
    assert.property(await pay({ date: addDays(TODAY, 1) }), 'date')
    assert.property(await pay({ fromAccountId: '' }), 'fromAccountId')
    assert.deepEqual(await expenses(), [])
  })

  test('says that the cost is due again when its expense is deleted', async ({ assert }) => {
    const { home, visit } = await signedIn()
    const item = await add(home)
    await visit(`/scheduled/${item.id}/pay`, payForm(home, TODAY), 'POST', '/scheduled')
    const entry = await Transaction.firstOrFail()

    await visit(`/transactions/${entry.id}`, {}, 'DELETE', '/scheduled')

    const { flash, upcoming } = await scheduledPage(visit)
    assert.equal(flash?.success, 'Deleted expense of ৳150.00. "Rent" is due again')
    assert.equal(upcoming[0].dueOn, TODAY)
  })

  test('keeps the links of a reminder for the notifications page', async ({ assert }) => {
    const { home, visit } = await signedIn()
    const item = await add(home)
    const [{ id }] = await db
      .table('notifications')
      .insert({
        kind: 'cost_due',
        household_id: item.householdId,
        scheduled_item_id: item.id,
        name: 'Rent',
        amount: 15_000,
        due_on: TODAY,
        made_on: TODAY,
        created_at: new Date(),
      })
      .returning('id')
    await db
      .table('notification_recipients')
      .insert({ notification_id: id, user_id: home.person.id })

    const { props } = await inertiaPage(visit, '/notifications')

    const [first] = props.notifications as { alert: { scheduledItemId: number } }[]
    assert.equal(first.alert.scheduledItemId, item.id)
  })

  test('shows Safe to spend and what is coming up on the dashboard', async ({ assert }) => {
    const { home, visit } = await signedIn()
    await createAccount({
      type: 'card',
      creditLimit: 1_000_000,
      statementDay: 1,
      dueDay: 15,
      openingBalance: -20_000,
    })
    // Overdue, so it counts whatever day of the month the test runs
    await add(home, { name: 'Late', frequency: 'once', nextDueOn: addDays(TODAY, -1) })
    for (let number = 1; number <= 5; number++) {
      await add(home, { name: `Old ${number}`, frequency: 'once', nextDueOn: addDays(TODAY, -40) })
    }

    const { props } = await inertiaPage(visit, '/dashboard')

    // 100,000 in the bank - 6 costs of 15,000 - 20,000 owed
    assert.deepEqual(props.safe, {
      money: 100_000,
      scheduled: 90_000,
      cardsOwed: 20_000,
      savings: 0,
      result: -10_000,
    })
    assert.lengthOf(props.coming as Row[], 5)
    assert.isAtLeast(props.comingMore as number, 1)
  })
})

/** Commits, so that two requests use connections of their own */
test.group('Scheduled, two payments at once', () => {
  test('gives one expense', async ({ assert, cleanup }) => {
    const home = await household()
    const other = await createPerson()
    const item = await add(home)
    cleanup(async () => {
      // Either of the two may have added the expense, so removeAll would miss it
      await db.from('scheduled_items').where('id', item.id).delete()
      await db.from('transactions').where('from_account_id', home.bank.id).delete()
      await removeAll(home)
      await other.delete()
    })
    const visits = [await signIn(home.person), await signIn(other)]

    // Both wait for the item, so neither has finished when the other starts
    const holder = await db.transaction()
    await holder.from('scheduled_items').where('id', item.id).forUpdate()
    const requests = visits.map((visit) =>
      visit(`/scheduled/${item.id}/pay`, payForm(home, TODAY), 'POST', '/scheduled')
    )
    await waitForLocks(2)
    await holder.commit()
    await Promise.all(requests)

    assert.deepEqual(await expenses(), [15_000])
  })
})
