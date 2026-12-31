import type User from '#models/user'
import type Household from '#models/household'
import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import PushDelivery from '#models/push_delivery'
import PushSubscription from '#models/push_subscription'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { deliverAlerts, saveAlert } from '#services/alerts/alert_delivery_service'
import { alertBody, alertTitle, type AlertMessage } from '#services/alerts/alert_text'
import { setMonthLimit } from '#services/planning/budget_service'
import { currentMonth, today } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { sweepLimitChecks } from '#services/planning/limit_check_service'
import { alertMessage, listNotifications, unreadCount } from '#services/alerts/notification_service'
import {
  pushesSettled,
  queuePushes,
  startPushes,
  sweepPushes,
} from '#services/alerts/push_delivery_service'
import { runReminders } from '#services/planning/reminder_service'
import {
  createOtherHousehold,
  createPerson,
  defaultHousehold,
  enter,
  memberFor,
} from '#tests/helpers/households'
import { cardFields, createAccount, createCategory, waitForLocks } from '#tests/helpers/ledger'
import { fakePushService, type FakeDevice } from '#tests/helpers/push'
import { addItem } from '#tests/helpers/scheduled'

/** Who gets an alert, and in which words, in every way out of the app */
test.group('Alert recipients', (group) => {
  /** Of everyone, the names by which the tests know them */
  let people: Record<string, User>
  let devices: { name: string; id: number; device: FakeDevice }[]
  let live: { name: string; alerts: AlertMessage[] }[]
  let home: Household
  let office: Household

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  // Before the rollback, which would fail what is still being sent
  group.each.setup(() => () => pushesSettled())
  group.each.setup(() => {
    live = []
    return transmit.on('broadcast', ({ channel, payload }) => {
      const found = Object.entries(people).find(([, { id }]) => channel === `alerts/${id}`)
      const { alerts } = payload as unknown as { alerts: AlertMessage[] }
      live.push({ name: found?.[0] ?? channel, alerts })
    })
  })

  /**
   * "both" is in Home and Office, "mate" only in Home, and "colleague" only in
   * Office. "stranger" has a household of their own, and "nobody" has none. Each
   * has push on, "both" on two devices.
   */
  async function setUp(cleanup: (callback: () => void) => void) {
    const both = await createPerson()
    home = await defaultHousehold()
    const mate = await createPerson()
    const other = await createOtherHousehold('Office')
    office = other.household
    await enter(both, office)
    // Back to the first one
    await both.merge({ currentHouseholdId: home.id }).save()
    const { owner: stranger } = await createOtherHousehold('Elsewhere')
    const nobody = await createPerson({ household: null })
    people = { both, mate, colleague: other.owner, stranger, nobody }

    const service = await fakePushService(cleanup)
    devices = []
    for (const name of ['both', 'both', 'mate', 'colleague', 'stranger', 'nobody']) {
      const device = service.device()
      const { id } = await device.saveFor(people[name])
      devices.push({ name, id, device })
    }
    return service
  }

  /** Everything that anyone got, as [name, title], by way */
  async function received() {
    await pushesSettled()
    const lists: string[][] = []
    for (const [name, user] of Object.entries(people)) {
      const { items } = await listNotifications(user)
      if (items.length !== (await unreadCount(user))) throw new Error('A wrong unread count')
      for (const { notification, householdName } of items.toReversed()) {
        const message = alertMessage(notification, {
          creator: notification.creator,
          householdName,
        })
        lists.push([name, alertTitle(message)])
      }
    }

    return {
      lists,
      live: live.flatMap(({ name, alerts }) => alerts.map((one) => [name, alertTitle(one)])),
      push: devices.flatMap(({ name, device }) =>
        device.messages().map(({ title }) => [name, title])
      ),
    }
  }

  /** What the list and the open screens show. Push has it once for each device. */
  const expected = (...rows: [string, string][]) => ({
    lists: rows,
    live: rows,
    push: rows.flatMap(([name, title]) =>
      devices.filter((one) => one.name === name).map(() => [name, title])
    ),
  })

  test('a limit alert goes to the members of its household', async ({ assert, cleanup }) => {
    await setUp(cleanup)
    const { both, mate } = people
    const food = await createCategory({ name: 'Food' })
    await setMonthLimit({ householdId: home.id }, food.id, currentMonth(), 100)
    const cash = await createAccount({ userId: mate.id })

    const input = { amount: 100, date: today(), note: null, categoryId: food.id }
    await createEntry(
      { ...input, type: 'expense', fromAccountId: cash.id },
      { id: mate.id, householdId: home.id }
    )
    await sweepLimitChecks()

    const { householdId } = await Notification.firstOrFail()
    assert.equal(householdId, home.id)
    assert.equal(both.currentHouseholdId, home.id)
    // Two people can get the same alert in different words
    assert.deepEqual(
      await received(),
      expected(['both', 'Food limit reached (Home)'], ['mate', 'Food limit reached'])
    )
  })

  test('a reminder of a cost goes to the members of its household', async ({ assert, cleanup }) => {
    await setUp(cleanup)
    const { colleague } = people
    const bank = await createAccount({ userId: colleague.id })
    const housing = await createCategory({ householdId: office.id })
    await addItem({ person: colleague, bank, housing }, { nextDueOn: today() })

    await runReminders(new Date(`${today()}T09:00:00+06:00`))

    assert.deepEqual(
      await received(),
      expected(['both', 'Rent due today (Office)'], ['colleague', 'Rent due today'])
    )
  })

  test('a reminder of a card goes once to its owner', async ({ assert, cleanup }) => {
    await setUp(cleanup)
    const day = today()
    await createAccount({
      ...cardFields,
      name: 'Visa',
      userId: people.both.id,
      openingBalance: -5_000,
      dueDay: Number(day.slice(8)),
    })

    await runReminders(new Date(`${day}T09:00:00+06:00`))

    // Theirs in both households, so it names neither
    assert.deepEqual(await received(), expected(['both', 'Visa card payment due today']))
  })

  test('all of a person arrives live in one message, and nobody else sees it', async ({
    assert,
    cleanup,
  }) => {
    await setUp(cleanup)
    for (const [name, household] of [
      ['mate', home],
      ['colleague', office],
    ] as const) {
      await addItem(
        {
          person: people[name],
          bank: await createAccount({ userId: people[name].id }),
          housing: await createCategory({ householdId: household.id }),
        },
        { name: `Rent of ${name}`, nextDueOn: today() }
      )
    }

    await runReminders(new Date(`${today()}T09:00:00+06:00`))

    assert.deepEqual(
      live.map(({ name, alerts }) => [name, alerts.map(alertTitle)]),
      [
        ['both', ['Rent of mate due today (Home)', 'Rent of colleague due today (Office)']],
        ['mate', ['Rent of mate due today']],
        ['colleague', ['Rent of colleague due today']],
      ]
    )
  })

  const reminder = () => ({
    kind: 'cost_due' as const,
    householdId: home.id,
    name: 'Rent',
    amount: 100,
    dueOn: today(),
    madeOn: today(),
  })

  test('push is queued for the devices of the given people only', async ({ assert, cleanup }) => {
    await setUp(cleanup)
    const expiresAt = DateTime.now().plus({ hours: 1 })
    const save = (...names: string[]) =>
      db.transaction((client) =>
        saveAlert(
          reminder(),
          { recipients: names.map((name) => people[name].id), expiresAt },
          client
        )
      )

    const alert = await save('both', 'nobody')
    const none = await save()

    const queued = await PushDelivery.query().orderBy('id')
    assert.deepEqual(
      queued.map((row) => [row.notificationId, row.pushSubscriptionId]),
      devices
        .filter(({ name }) => name === 'both' || name === 'nobody')
        .map(({ id }) => [alert.id, id])
    )
    const recipients = await NotificationRecipient.query().where('notificationId', none.id)
    assert.lengthOf(recipients, 0)
    await deliverAlerts([none])
    assert.lengthOf(live, 0)
  })

  test('push queued for a device is dropped once the device is of someone else', async ({
    assert,
    cleanup,
  }) => {
    const service = await setUp(cleanup)
    const [first, second] = devices
    const expiresAt = DateTime.now().plus({ hours: 1 })
    await db.transaction((client) =>
      saveAlert(reminder(), { recipients: [people.both.id], expiresAt }, client)
    )

    await PushSubscription.query().where('id', first.id).update({ userId: people.stranger.id })
    await sweepPushes()
    await pushesSettled()

    assert.lengthOf(first.device.requests(), 0)
    assert.lengthOf(second.device.requests(), 1)
    assert.lengthOf(service.received, 1)
    assert.lengthOf(await PushDelivery.all(), 0)
  })

  test('the name follows from the households of the moment', async ({ assert, cleanup }) => {
    await setUp(cleanup)
    await addItem(
      {
        person: people.mate,
        bank: await createAccount({ userId: people.mate.id }),
        housing: await createCategory({ householdId: home.id }),
      },
      { nextDueOn: today() }
    )
    await runReminders(new Date(`${today()}T09:00:00+06:00`))
    const nameFor = async (name: string) => {
      const { items } = await listNotifications(people[name])
      return items.map(({ householdName }) => householdName)
    }
    assert.deepEqual(await nameFor('mate'), [null])

    await enter(people.mate, office)
    assert.deepEqual(await nameFor('mate'), ['Home'])
    assert.deepEqual(await nameFor('both'), ['Home'])
    const [message] = live[0].alerts
    assert.notInclude(alertBody(message), 'Home')
  })
})

/** Committed for real, as this needs two connections */
test('push skips a device that is being logged out', async ({ assert, cleanup }) => {
  const service = await fakePushService(cleanup)
  const person = await createPerson()
  cleanup(async () => {
    await db.from('notifications').delete()
    await db.from('households').delete()
    await db.from('users').delete()
  })
  const [leaving, staying] = [service.device(), service.device()]
  const { id } = await leaving.saveFor(person)
  const kept = await staying.saveFor(person)

  const logout = await db.transaction()
  await logout.from('push_subscriptions').where({ id }).delete()
  const saving = db.transaction(async (client) => {
    const { householdId } = memberFor(person)
    const alert = await Notification.create(
      { kind: 'cost_due', householdId, name: 'Rent', amount: 1, dueOn: today(), madeOn: today() },
      { client }
    )
    await NotificationRecipient.create({ notificationId: alert.id, userId: person.id }, { client })
    await queuePushes(alert, DateTime.now().plus({ hours: 1 }), client)
  })
  await waitForLocks(1)
  await logout.commit()
  await saving

  const queued = await PushDelivery.all()
  assert.deepEqual(
    queued.map((row) => row.pushSubscriptionId),
    [kept.id]
  )
  await startPushes()
  await pushesSettled()
  assert.lengthOf(leaving.requests(), 0)
})
