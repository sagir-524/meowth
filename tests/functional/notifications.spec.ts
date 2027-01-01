import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import transmit from '@adonisjs/transmit/services/main'
import Account from '#models/account'
import type User from '#models/user'
import Category from '#models/category'
import Notification from '#models/notification'
import { alertChannel } from '#shared/alert_text'
import { setMonthLimit } from '#services/planning/budget_service'
import { currentMonth, today } from '#utils/dates'
import { createEntry, deleteEntry } from '#services/ledger/ledger_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import { createLoan } from '#services/loans/loan_service'
import { closeOutdatedStreams } from '#services/system/live_stream_service'
import { sweepLimitChecks } from '#services/planning/limit_check_service'
import {
  listNotifications,
  markRead,
  PER_PAGE,
  unreadCount,
} from '#services/alerts/notification_service'
import { runReminders } from '#services/planning/reminder_service'
import { resetPassword } from '#services/auth/user_account_service'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
} from '#tests/helpers/ledger'
import { addItem } from '#tests/helpers/scheduled'
import {
  createOtherHousehold,
  enter,
  inDefaultHousehold,
  memberFor,
} from '#tests/helpers/households'
import type { HouseholdRef } from '#services/members/member'

/** The household that "createCategory" and "createPerson" use. Set before each test. */
let ours: HouseholdRef

async function inOurHousehold() {
  ours = await inDefaultHousehold()
}

const SUBSCRIBE = '/__transmit/subscribe'
const UNSUBSCRIBE = '/__transmit/unsubscribe'

/** The HTTP status of a request */
async function statusOf(response: Promise<Response>) {
  const { status } = await response
  return status
}

async function signedIn(person?: User, extra: Record<string, string> = {}) {
  const user = person ?? (await createPerson())
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: user.email, password: 'password', ...extra })

  return { visit, user }
}

/** Food with a limit of ৳100.00 and Groceries under it with ৳50.00 */
async function limits() {
  const food = await createCategory({ name: 'Food' })
  const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
  await setMonthLimit(ours, food.id, currentMonth(), 100_00)
  await setMonthLimit(ours, groceries.id, currentMonth(), 50_00)
  const cash = await createAccount({ type: 'cash' })

  return { food, groceries, cash }
}

/** Saves an expense and checks it, as the worker does */
async function spend(user: User, amount: number, category: Category, accountId: number) {
  await giveAccess(await Account.findOrFail(accountId), user, { spend: true })
  const entry = await createEntry(
    {
      type: 'expense',
      fromAccountId: accountId,
      categoryId: category.id,
      amount,
      date: today(),
      note: null,
    },
    memberFor(user)
  )
  await sweepLimitChecks()

  return entry
}

/** An open event stream, read one message at a time */
async function openStream(visit: Browser, uid: string) {
  const response = await visit(`/__transmit/events?uid=${uid}`)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''

  /** The next message on a channel, or null once the server ends the stream */
  async function next(): Promise<{ channel: string; payload: any } | null> {
    while (true) {
      const found = buffer.match(/data: (.*)\n\n/)
      if (found) {
        buffer = buffer.slice(found.index! + found[0].length)
        const message = JSON.parse(found[1])
        // Sent every 25 seconds, whatever the test does
        if (message.channel === '$$transmit/ping') continue
        return message
      }

      // A destroyed connection ends the read with an error
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (chunk.done) return null
      buffer += chunk.value
    }
  }

  return { response, next, close: () => reader.cancel().catch(() => {}) }
}

test.group('Live channel', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('every route of it refuses a signed-out request without redirecting', async ({ assert }) => {
    const visit = browser()
    await visit('/login')
    const person = await createPerson()
    const channel = alertChannel(person.id)

    const answers = [
      await visit('/__transmit/events?uid=nobody'),
      await visit(SUBSCRIBE, { uid: 'nobody', channel }),
      await visit(UNSUBSCRIBE, { uid: 'nobody', channel }),
      await visit('/notifications/unread'),
    ]

    assert.deepEqual(
      answers.map((response) => response.status),
      [401, 401, 401, 401]
    )
    assert.isTrue(transmit.getSubscribersFor(channel).length === 0)
  })

  test('its POST routes need the CSRF token', async ({ assert }) => {
    const { visit, user } = await signedIn()
    const channel = alertChannel(user.id)
    const stream = await openStream(visit, 'csrf')
    visit.cookies.delete('XSRF-TOKEN')

    const response = await visit(SUBSCRIBE, { uid: 'csrf', channel })

    assert.notEqual(response.status, 204)
    assert.notInclude(transmit.getSubscribersFor(channel), 'csrf')
    await stream.close()
  })

  test('a signed-in screen receives the alerts of an expense in one message', async ({
    assert,
  }) => {
    const { visit, user } = await signedIn()
    const { food, groceries, cash } = await limits()
    const stream = await openStream(visit, 'screen')
    assert.equal(stream.response.headers.get('content-type'), 'text/event-stream')
    const channel = alertChannel(user.id)
    assert.equal(await statusOf(visit(SUBSCRIBE, { uid: 'screen', channel })), 204)

    await spend(user, 120_00, groceries, cash.id)

    const message = await stream.next()
    const [first, second] = await Notification.query().orderBy('id')
    const shared = {
      kind: 'limit',
      householdName: null,
      expenseCategoryName: 'Groceries',
      amount: 120_00,
      total: 120_00,
      month: currentMonth(),
      creatorName: 'Ledger',
    }
    assert.deepEqual(message, {
      channel,
      payload: {
        alerts: [
          {
            id: first.id,
            categoryId: groceries.id,
            categoryName: 'Groceries',
            limitAmount: 50_00,
            ...shared,
          },
          {
            id: second.id,
            categoryId: food.id,
            categoryName: 'Food',
            limitAmount: 100_00,
            ...shared,
          },
        ],
      },
    })
    await stream.close()
  })

  test('a signed-in screen receives the reminders of a day, and lists them', async ({ assert }) => {
    const { visit, user } = await signedIn()
    const bank = await createAccount()
    await giveAccess(bank, user, { spend: true })
    const visa = await createAccount({
      ...cardFields,
      name: 'Visa',
      openingBalance: -50_00,
      userId: user.id,
    })
    const housing = await createCategory()
    const item = await addItem({ person: user, bank, housing }, { nextDueOn: '2026-03-31' })
    const stream = await openStream(visit, 'reminded')
    await visit(SUBSCRIBE, { uid: 'reminded', channel: alertChannel(user.id) })

    // 08:00 in Dhaka
    await runReminders(new Date('2026-03-31T02:00:00Z'))

    const shared = { dueOn: '2026-03-31', madeOn: '2026-03-31' }
    const cost = { ...shared, kind: 'cost_due', name: 'Rent', amount: 150_00 }
    const bill = { ...shared, kind: 'card_due', name: 'Visa', amount: 50_00 }
    const message = await stream.next()
    const { alerts } = message!.payload
    assert.containsSubset(alerts, [
      { ...cost, scheduledItemId: item.id, accountId: null },
      { ...bill, scheduledItemId: null, accountId: visa.id },
    ])
    const { props } = await inertiaPage(visit, '/notifications')
    const listed = props.notifications as { alert: object; read: boolean }[]
    assert.deepEqual(
      listed.map(({ alert }) => alert),
      alerts.toReversed()
    )
    assert.equal(props.unreadNotifications, 2)
    await stream.close()
  })

  test("logging out ends the person's open streams", async ({ assert }) => {
    const { visit } = await signedIn()
    const stream = await openStream(visit, 'leaving')

    await visit('/logout', {})

    assert.isNull(await stream.next())
    assert.equal(await statusOf(visit('/__transmit/events?uid=leaving')), 401)
  })

  test('a password reset ends the open streams at the next check', async ({ assert }) => {
    const { visit, user } = await signedIn()
    const other = await signedIn()
    const stream = await openStream(visit, 'reset')
    const kept = await openStream(other.visit, 'kept')
    const channel = alertChannel(other.user.id)
    await other.visit(SUBSCRIBE, { uid: 'kept', channel })

    await resetPassword(user, { password: 'another-one', passwordConfirmation: 'another-one' })
    await closeOutdatedStreams()

    assert.isNull(await stream.next())
    transmit.broadcast(channel, { still: 'here' })
    assert.deepEqual(await kept.next(), { channel, payload: { still: 'here' } })
    await kept.close()
  })

  test('it never signs a person in from "Remember me"', async ({ assert }) => {
    const { visit } = await signedIn(undefined, { remember: 'on' })
    const remembered = visit.cookies.get('remember_web')
    visit.cookies.delete('adonis-session')

    assert.equal(await statusOf(visit('/__transmit/events?uid=idle')), 401)
    assert.equal(await statusOf(visit('/notifications/unread')), 401)
    assert.equal(visit.cookies.get('remember_web'), remembered)

    // The next page does
    assert.equal(await statusOf(visit('/dashboard')), 200)
  })

  test('its requests leave a waiting flash message for the page', async ({ assert }) => {
    const { visit, user } = await signedIn()
    await visit('/notifications/read', {})

    const stream = await openStream(visit, 'flash')
    await visit(SUBSCRIBE, { uid: 'flash', channel: alertChannel(user.id) })
    await visit('/notifications/unread')

    const page = await inertiaPage(visit, '/notifications')
    assert.equal(page.flash?.success, 'All notifications marked as read')
    await stream.close()
  })
})

test.group('Notifications page', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  type Item = {
    alert: { id: number; categoryName: string; categoryId: number | null }
    read: boolean
  }

  async function listed(visit: Browser, query = '') {
    const { props, component } = await inertiaPage(visit, `/notifications${query}`)
    assert(component === 'notifications/index')

    return {
      items: props.notifications as Item[],
      pagination: props.pagination as { page: number; lastPage: number; total: number },
      unread: props.unreadNotifications as number,
    }
  }

  function assert(value: boolean) {
    if (!value) throw new Error('Not the notifications page')
  }

  test('needs sign-in', async ({ assert: check }) => {
    const visit = browser()
    await visit('/login')

    for (const response of [
      await visit('/notifications'),
      await visit('/notifications/read', {}),
      await visit('/notifications/1/read', {}),
    ]) {
      check.equal(response.status, 302)
      check.equal(response.headers.get('location'), '/login')
    }
  })

  test('lists alerts newest first, and marks nothing by being opened', async ({
    assert: check,
  }) => {
    const { visit, user } = await signedIn()
    const { groceries, cash } = await limits()
    await spend(user, 50_00, groceries, cash.id)
    await spend(user, 50_00, groceries, cash.id)

    const first = await listed(visit)
    const second = await listed(visit)

    check.deepEqual(
      first.items.map(({ alert }) => alert.categoryName),
      ['Food', 'Groceries', 'Groceries']
    )
    check.equal(second.unread, 3)
    check.isTrue(second.items.every((item) => !item.read))
    const response = await visit('/notifications/unread')
    check.deepEqual(await response.json(), { unread: 3 })
  })

  test('one or all are read for one person only', async ({ assert: check }) => {
    const { visit, user } = await signedIn()
    const { visit: otherVisit, user: other } = await signedIn()
    const { groceries, cash } = await limits()
    await spend(user, 100_00, groceries, cash.id)
    const { items } = await listed(visit)
    const [latest] = items

    await visit(`/notifications/${latest.alert.id}/read`, {})
    const after = await listed(visit)
    check.deepEqual(
      after.items.map((item) => item.read),
      [true, false]
    )
    check.equal(after.unread, 1)
    const theirs = await listed(otherVisit)
    check.equal(theirs.unread, 2)

    await visit('/notifications/read', {})
    const done = await listed(visit)
    check.equal(done.unread, 0)
    check.equal(await unreadCount(other), 2)
  })

  test('someone who never got an alert cannot change it', async ({ assert: check }) => {
    const user = await createPerson()
    const { groceries, cash } = await limits()
    await spend(user, 50_00, groceries, cash.id)
    const { visit, user: newcomer } = await signedIn()
    const { items } = await listNotifications(user)
    const [{ notification }] = items

    await visit(`/notifications/${notification.id}/read`, {})
    await visit('/notifications/read', {})
    await markRead(newcomer, notification.id)

    const { pagination } = await listed(visit)
    check.equal(pagination.total, 0)
    check.equal(await unreadCount(user), 1)
  })

  test('comes in pages', async ({ assert: check }) => {
    const { visit, user } = await signedIn()
    const { groceries, cash } = await limits()
    await spend(user, 50_00, groceries, cash.id)
    for (let index = 0; index < PER_PAGE; index++) {
      await spend(user, 1_00, groceries, cash.id)
    }

    // Groceries is reached by every expense, Food by none: the total stays under ৳100.00
    const total = await unreadCount(user)
    const first = await listed(visit)
    const last = await listed(visit, '?page=99')

    check.equal(total, PER_PAGE + 1)
    check.lengthOf(first.items, PER_PAGE)
    check.deepEqual(last.pagination, { page: 2, lastPage: 2, total })
    check.lengthOf(last.items, 1)
  })

  test('keeps an alert whose expense and categories are gone', async ({ assert: check }) => {
    const { visit, user } = await signedIn()
    const { food, groceries, cash } = await limits()
    const entry = await spend(user, 50_00, groceries, cash.id)

    await deleteEntry(entry.id, memberFor(user))
    await Category.query().where('id', groceries.id).delete()
    await Category.query().where('id', food.id).delete()

    const { items } = await listed(visit)
    const [item] = items
    check.equal(item.alert.categoryName, 'Groceries')
    check.isNull(item.alert.categoryId)
  })
})

test.group('Notifications of a loan', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  const LIST = '/notifications'
  const open = (visit: Browser, { id }: { id: number }) =>
    visit(`${LIST}/${id}/open`, {}, 'POST', LIST)

  /** Ann shares a loan with Ben */
  async function sharedLoan() {
    const ann = await createPerson({ fullName: 'Ann' })
    const ben = await createPerson({ fullName: 'Ben' })
    const { loan } = await createLoan(
      {
        ...{ person: 'Rahim', direction: 'lent', amount: 5_000_00, date: today() },
        ...{ dueOn: null, note: null, accountId: null, predatesApp: true },
      },
      memberFor(ann)
    )
    const share = (shared: boolean) =>
      setSharing(
        loan.id,
        { everyone: false, people: [{ userId: ben.id, shared, manage: false }] },
        memberFor(ann)
      )
    const { alert } = await share(true)

    return { ann, ben, loan, alert: alert!, share }
  }

  test('lists it, and opens the loan', async ({ assert }) => {
    const { ben, loan, alert } = await sharedLoan()
    const { visit } = await signedIn(ben)

    const { props } = await inertiaPage(visit, LIST)
    const [{ alert: listed }] = props.notifications as { alert: object }[]
    assert.deepEqual(listed, {
      ...{ kind: 'loan_shared', id: alert.id, householdName: null, loanId: loan.id },
      ...{ person: 'Rahim', amount: 5_000_00, outstanding: 5_000_00, creatorName: 'Ann' },
    })

    const response = await open(visit, alert)

    assert.equal(response.headers.get('location'), `/loans/${loan.id}`)
    const page = await inertiaPage(visit, `/loans/${loan.id}`)
    assert.equal(page.component, 'loans/show')
  })

  test('opens its household before the loan', async ({ assert }) => {
    const { ben, loan, alert } = await sharedLoan()
    const { household } = await createOtherHousehold('Office')
    // Which also opens it
    await enter(ben, household)
    const { visit } = await signedIn(ben)

    const response = await open(visit, alert)

    assert.equal(response.headers.get('location'), `/loans/${loan.id}`)
    const page = await inertiaPage(visit, `/loans/${loan.id}`)
    assert.equal(page.component, 'loans/show')
    assert.equal(page.props.householdId, loan.householdId)
    assert.include(page.flash?.success as string, 'Opened')
  })

  test('is not theirs to open once the loan is no longer shared', async ({ assert }) => {
    const { ben, alert, share } = await sharedLoan()
    const { visit } = await signedIn(ben)
    await share(false)

    const response = await open(visit, alert)

    assert.equal(response.headers.get('location'), LIST)
    const { flash, props } = await inertiaPage(visit, LIST)
    assert.equal(flash?.error, 'What this notification is about no longer exists')
    assert.lengthOf(props.notifications as object[], 0)
    assert.equal(props.unreadNotifications, 0)
  })
})
