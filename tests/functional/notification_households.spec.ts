import User from '#models/user'
import type Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import transmit from '@adonisjs/transmit/services/main'
import { deliverAlerts } from '#services/alert_delivery'
import { alertChannel, alertTitle, type AlertMessage } from '#services/alert_text'
import { deleteScheduledItem } from '#services/scheduled_items'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import {
  createOtherHousehold,
  createPerson,
  defaultHousehold,
  enter,
  memberFor,
} from '#tests/helpers/households'
import { cardFields, createAccount, createCategory } from '#tests/helpers/ledger'
import { addItem } from '#tests/helpers/scheduled'

const SUBSCRIBE = '/__transmit/subscribe'
const LIST = '/notifications'
const GONE = 'What this notification is about no longer exists'

async function signedIn(person: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return visit
}

/** An open stream, with everything that reaches it */
async function listen(visit: Browser, uid: string, channel: string) {
  const stream = await visit(`/__transmit/events?uid=${uid}`)
  const { status } = await visit(SUBSCRIBE, { uid, channel })
  const messages: { channel: string; payload: any }[] = []
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
  const reading = (async () => {
    let buffer = ''
    while (true) {
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (chunk.done) return
      buffer += chunk.value
      let found
      while ((found = buffer.match(/data: (.*)\n\n/))) {
        buffer = buffer.slice(found.index! + found[0].length)
        messages.push(JSON.parse(found[1]))
      }
    }
  })()

  return {
    status,
    messages,
    /** Waits until everything sent so far has arrived, and ends the stream */
    async close() {
      transmit.broadcast(channel, 'last')
      for (let wait = 0; messages.at(-1)?.payload !== 'last'; wait++) {
        if (wait === 400) throw new Error('The stream got nothing')
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      messages.pop()
      // What Redis brings back a second time would come after that
      await new Promise((resolve) => setTimeout(resolve, 100))
      await reader.cancel().catch(() => {})
      await reading
    },
  }
}

async function openIdOf({ id }: User) {
  const { currentHouseholdId } = await User.findOrFail(id)
  return currentHouseholdId
}

/** Saves a notification about one of the household's scheduled costs */
async function remindOf(household: Household, member: User, people: User[], name = 'Rent') {
  const housing = await createCategory({ householdId: household.id })
  const bank = await createAccount({ userId: member.id })
  const person = await User.findOrFail(member.id)
  person.currentHouseholdId = household.id
  const item = await addItem({ person, bank, housing }, { name })
  const notification = await Notification.create({
    kind: 'cost_due',
    householdId: household.id,
    scheduledItemId: item.id,
    name,
    amount: 100,
    dueOn: '2026-03-31',
    madeOn: '2026-03-31',
  })
  await give(notification, people)

  return { notification, item }
}

async function give({ id }: Notification, people: User[]) {
  for (const { id: userId } of people) {
    await NotificationRecipient.create({ notificationId: id, userId })
  }
}

/** "person" is in Home, which is open, and in Office. "owner" is only in Office. */
async function setUp() {
  const person = await createPerson()
  const home = await defaultHousehold()
  const { household: office, owner } = await createOtherHousehold('Office')
  await enter(person, office)
  await person.merge({ currentHouseholdId: home.id }).save()

  return { person, owner, home, office }
}

test.group('The live channel of a person', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('is theirs alone, by its exact name', async ({ assert }) => {
    const { person, owner } = await setUp()
    const visit = await signedIn(person)
    const own = alertChannel(person.id)
    const wrong = [
      'alerts',
      alertChannel(owner.id),
      alertChannel(0),
      `${own}/`,
      `/${own}`,
      `/${own}/`,
      `alerts//${person.id}`,
      `alerts/0${person.id}`,
      `alerts/+${person.id}`,
      `alerts/${person.id}.0`,
      `alerts/ ${person.id}`,
      `alerts/${person.id}/more`,
      `alerts/:id`,
      `alerts/*`,
      `alerts/%31`,
      own.toUpperCase(),
      '*',
      '',
      'anything',
      [own],
      [own, alertChannel(owner.id)],
      { 0: own },
      null,
    ]
    await visit('/__transmit/events?uid=screen').then((response) => response.body?.cancel())

    for (const path of [SUBSCRIBE, '/__transmit/unsubscribe']) {
      for (const channel of wrong) {
        const { status } = await visit(path, { uid: 'screen', channel } as any)
        assert.equal(status, 403, `${path} ${JSON.stringify(channel)}`)
      }
      const missing = await visit(path, { uid: 'screen' })
      assert.equal(missing.status, 403)
      const allowed = await visit(path, { uid: 'screen', channel: own })
      assert.equal(allowed.status, 204)
      // Named in the address instead, it is checked all the same
      const query = await visit(`${path}?channel=${alertChannel(owner.id)}`, { uid: 'screen' })
      assert.equal(query.status, 403)
    }
  })

  test('works for someone without a household', async ({ assert }) => {
    const person = await createPerson({ household: null })
    const visit = await signedIn(person)

    const stream = await listen(visit, 'alone', alertChannel(person.id))
    await stream.close()

    assert.equal(stream.status, 204)
  })

  test('gets their alerts once each from the web server, and no others', async ({ assert }) => {
    const { person, owner, home, office } = await setUp()
    const stranger = await createPerson({ household: null })
    const screens = []
    for (const [index, user] of [person, owner, stranger].entries()) {
      screens.push(await listen(await signedIn(user), `screen${index}`, alertChannel(user.id)))
    }
    const { notification: atHome } = await remindOf(home, person, [person])
    const { notification: atOffice } = await remindOf(office, owner, [person, owner], 'Desk')

    // This process is the web server here
    await deliverAlerts([atHome, atOffice])

    for (const screen of screens) await screen.close()
    const titles = screens.map(({ messages }) =>
      messages.map(({ payload }) => (payload.alerts as AlertMessage[]).map(alertTitle))
    )
    assert.deepEqual(titles, [
      [['Rent due today (Home)', 'Desk due today (Office)']],
      [['Desk due today']],
      [],
    ])
  })
})

test.group('Opening a notification', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  const open = (visit: Browser, { id }: { id: number }) =>
    visit(`${LIST}/${id}/open`, {}, 'POST', LIST)

  test('opens its household first', async ({ assert }) => {
    const { person, owner, home, office } = await setUp()
    const visit = await signedIn(person)
    const { notification } = await remindOf(office, owner, [person, owner])
    // The list has those of both, and only names the household to who is in several
    const { props } = await inertiaPage(visit, LIST)
    const [{ alert }] = props.notifications as { alert: AlertMessage }[]
    assert.equal(alertTitle(alert), 'Rent due today (Office)')
    assert.equal(await openIdOf(person), home.id)

    const response = await open(visit, notification)

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), '/scheduled')
    assert.equal(await openIdOf(person), office.id)
    const page = await inertiaPage(visit, '/scheduled')
    assert.equal(page.props.householdId, office.id)
    assert.equal(page.flash?.success, 'Opened "Office"')
    assert.lengthOf(page.props.items as object[], 1)
  })

  test('goes to the entries of a limit, in the open household', async ({ assert }) => {
    const { person, home } = await setUp()
    const visit = await signedIn(person)
    const food = await createCategory({ name: 'Food' })
    const notification = await Notification.create({
      kind: 'limit',
      householdId: home.id,
      categoryId: food.id,
      categoryName: 'Food',
      expenseCategoryName: 'Food',
      amount: 1,
      total: 1,
      limitAmount: 1,
      month: '2026-03',
      createdBy: person.id,
    })
    await give(notification, [person])

    // An address from the browser is ignored
    const response = await visit(
      `${LIST}/${notification.id}/open?to=https://example.com`,
      { to: 'https://example.com', url: 'https://example.com' },
      'POST',
      LIST
    )

    assert.equal(
      response.headers.get('location'),
      `/transactions?category=${food.id}&month=2026-03`
    )
    assert.equal(await openIdOf(person), home.id)
    const { flash } = await inertiaPage(visit, '/transactions')
    assert.isUndefined(flash?.success)
  })

  test('about a card opens no other household', async ({ assert }) => {
    const { person, home } = await setUp()
    const visit = await signedIn(person)
    const card = await createAccount({ ...cardFields, userId: person.id })
    const notification = await Notification.create({
      kind: 'card_due',
      accountId: card.id,
      name: 'Visa',
      amount: 1,
      dueOn: '2026-03-31',
      madeOn: '2026-03-31',
    })
    await give(notification, [person])

    const response = await open(visit, notification)

    assert.equal(response.headers.get('location'), '/accounts')
    assert.equal(await openIdOf(person), home.id)
  })

  test('of a household they have left does not let them in', async ({ assert }) => {
    const { person, owner, home, office } = await setUp()
    const visit = await signedIn(person)
    const { notification } = await remindOf(office, owner, [person, owner])
    await HouseholdMember.query().where({ userId: person.id, householdId: office.id }).delete()

    const response = await open(visit, notification)

    assert.equal(response.headers.get('location'), LIST)
    assert.equal(await openIdOf(person), home.id)
    const { flash, props } = await inertiaPage(visit, LIST)
    assert.equal(flash?.error, 'You do not belong to this household')
    assert.equal(props.householdId, home.id)
  })

  test('that is not theirs or does not exist changes nothing', async ({ assert }) => {
    const { person, owner, home, office } = await setUp()
    const visit = await signedIn(person)
    // They are in this household, but it was not for them
    const { notification } = await remindOf(office, owner, [owner])

    for (const id of [notification.id, 2_147_483_647, 99_999_999_999, 0]) {
      const response = await open(visit, { id })
      assert.equal(response.headers.get('location'), LIST)
      const { flash } = await inertiaPage(visit, LIST)
      assert.equal(flash?.error, GONE)
    }
    assert.equal(await openIdOf(person), home.id)
  })

  test('about something that is gone stays on the list', async ({ assert }) => {
    const { person, owner, home, office } = await setUp()
    const visit = await signedIn(person)
    const { notification, item } = await remindOf(office, owner, [person])
    await deleteScheduledItem(item.id, memberFor(owner))

    await open(visit, notification)

    const { flash } = await inertiaPage(visit, LIST)
    assert.equal(flash?.error, GONE)
    assert.equal(await openIdOf(person), home.id)
  })

  test('works only by POST, with sign-in and the CSRF token', async ({ assert }) => {
    const { person, owner, home, office } = await setUp()
    const visit = await signedIn(person)
    const { notification } = await remindOf(office, owner, [person])
    const path = `${LIST}/${notification.id}/open`

    const read = await visit(path)
    assert.equal(read.status, 404)
    visit.cookies.delete('XSRF-TOKEN')
    await open(visit, notification)
    const out = browser()
    await out('/login')
    const response = await open(out, notification)

    assert.equal(response.headers.get('location'), '/login')
    assert.equal(await openIdOf(person), home.id)
  })

  test('someone without a household can list and open theirs', async ({ assert }) => {
    const { owner, office } = await setUp()
    const person = await createPerson({ household: null })
    const visit = await signedIn(person)
    const { notification } = await remindOf(office, owner, [person])

    const { props } = await inertiaPage(visit, LIST)
    assert.equal(props.unreadNotifications, 1)
    assert.lengthOf(props.notifications as object[], 1)
    const response = await open(visit, notification)

    assert.equal(response.headers.get('location'), LIST)
    assert.isNull(await openIdOf(person))
  })
})
