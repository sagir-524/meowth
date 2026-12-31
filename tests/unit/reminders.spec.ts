import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import PushDelivery from '#models/push_delivery'
import User from '#models/user'
import Household from '#models/household'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import emitter from '@adonisjs/core/services/emitter'
import testUtils from '@adonisjs/core/services/test_utils'
import { alertTitle } from '#services/alerts/alert_text'
import { addDays, endOfDay, today } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { alertMessage } from '#services/alerts/notification_service'
import { pushesSettled, sweepPushes } from '#services/alerts/push_delivery_service'
import { periods, runReminders } from '#services/planning/reminder_service'
import { markPaid } from '#services/planning/scheduled_item_service'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  waitForLocks,
} from '#tests/helpers/ledger'
import { fakePushService } from '#tests/helpers/push'
import { addItem, household, payment, removeAll, type Home } from '#tests/helpers/scheduled'
import { createOtherHousehold, enter, memberFor } from '#tests/helpers/households'

/** A moment in Bangladesh */
const at = (day: string, time = '08:00:00') => new Date(`${day}T${time}+06:00`)

/** The titles of the reminders made then */
async function remind(day: string, time?: string) {
  const reminders = await runReminders(at(day, time))
  return reminders.map((reminder) =>
    alertTitle(alertMessage(reminder, { creator: null, householdName: null }))
  )
}

/** As if the reminders of that day were made, for each household there is and for the cards */
async function markDone(day: string) {
  const households = await Household.all()
  await db.table('reminder_days').multiInsert(
    [...households.map(({ id }) => id), null].map((id) => ({
      household_id: id,
      day,
      created_at: new Date(),
    }))
  )
}

/** The series that have this day: households, and null for the cards */
async function doneOn(day: string) {
  const rows = await db.from('reminder_days').where({ day }).orderBy('household_id')
  return rows.map((row) => row.household_id as number | null)
}

test.group('Reminder periods', () => {
  test('on {day} after {last}')
    .with([
      // Every day: one date for each
      { day: '2026-03-10', last: '2026-03-09', due: ['10', '10'], before: ['13', '13'] },
      { day: '2026-03-10', last: '2026-03-08', due: ['09', '10'], before: ['12', '13'] },
      // Never a "before" for a date that has come
      { day: '2026-03-10', last: '2026-03-01', due: ['02', '10'], before: ['11', '13'] },
    ])
    .run(({ assert }, { day, last, due, before }) => {
      const dates = ([from, to]: string[]) => ({ from: `2026-03-${from}`, to: `2026-03-${to}` })
      assert.deepEqual(periods(day, last), { due: dates(due), before: dates(before) })
    })
})

test.group('Reminders', (group) => {
  let home: Home

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await household()
  })

  test('come 3 days before and on the day, from 08:00 on', async ({ assert }) => {
    await addItem(home, { nextDueOn: '2026-03-31' })

    const made: [string, string[]][] = []
    for (let day = '2026-03-25'; day <= '2026-04-02'; day = addDays(day, 1)) {
      assert.deepEqual(await remind(day, '07:59:59'), [], `${day}, too early`)
      const titles = await remind(day)
      if (titles.length > 0) made.push([day, titles])
      assert.deepEqual(await remind(day), [], `${day}, again`)
      assert.deepEqual(await remind(day, '23:59:59'), [], `${day}, late`)
    }

    assert.deepEqual(made, [
      ['2026-03-28', ['Rent due in 3 days']],
      ['2026-03-31', ['Rent due today']],
    ])
  })

  test('are made later that day if the worker was off at 08:00', async ({ assert }) => {
    await addItem(home, { nextDueOn: '2026-03-31' })
    assert.deepEqual(await remind('2026-03-31', '23:59:00'), ['Rent due today'])
  })

  test('are saved for everyone, with what they have to say', async ({ assert }) => {
    await createPerson()
    const item = await addItem(home, { nextDueOn: '2026-03-31' })
    await runReminders(at('2026-03-28'))

    const reminder = await Notification.firstOrFail()
    assert.containsSubset(reminder.serialize(), {
      kind: 'cost_due',
      scheduledItemId: item.id,
      name: 'Rent',
      amount: 15_000,
      dueOn: '2026-03-31',
      madeOn: '2026-03-28',
      createdBy: null,
      categoryId: null,
    })
    const people = await User.query().orderBy('id')
    const recipients = await NotificationRecipient.query().orderBy('userId')
    assert.deepEqual(
      recipients.map(({ userId, readAt }) => [userId, readAt]),
      people.map(({ id }) => [id, null])
    )

    // It outlives the cost
    await item.delete()
    await reminder.refresh()
    assert.isNull(reminder.scheduledItemId)
    assert.equal(reminder.name, 'Rent')
  })

  test('skip what is paid, also ahead of time', async ({ assert }) => {
    const item = await addItem(home, { nextDueOn: '2026-01-31' })
    await markPaid(
      item.id,
      payment(home, '2026-01-31', { date: '2026-01-30' }),
      memberFor(home.person)
    )
    assert.deepEqual(await remind('2026-01-31'), [])

    assert.deepEqual(await remind('2026-02-25'), ['Rent due in 3 days'])
    await markPaid(
      item.id,
      payment(home, '2026-02-28', { date: '2026-02-26' }),
      memberFor(home.person)
    )
    assert.deepEqual(await remind('2026-02-28'), [])
  })

  test('an overdue date does not hide later ones', async ({ assert }) => {
    await addItem(home, { name: 'Cleaner', frequency: 'weekly', nextDueOn: '2026-03-02' })

    assert.deepEqual(await remind('2026-03-13'), ['Cleaner due in 3 days'])
    assert.deepEqual(await remind('2026-03-16'), ['Cleaner due today'])
  })

  test('a first run says nothing of the past', async ({ assert }) => {
    await addItem(home, { frequency: 'weekly', nextDueOn: '2026-01-05' })
    await addItem(home, { name: 'Tomorrow', nextDueOn: '2026-03-11' })

    // Mondays, so the 9th was yesterday
    assert.deepEqual(await remind('2026-03-10'), [])
  })

  test('missed days are made up for once', async ({ assert }) => {
    await markDone('2026-12-22')
    const items = {
      'Before the pause': '2026-12-22',
      'Missed': '2026-12-24',
      'Now': '2026-12-26',
      'Tomorrow': '2026-12-27',
      'In three': '2026-12-29',
      'In four': '2026-12-30',
      // Its first reminder came on the 22nd
      'Reminded': '2026-12-25',
    }
    for (const [name, nextDueOn] of Object.entries(items)) await addItem(home, { name, nextDueOn })

    assert.deepEqual(await remind('2026-12-26'), [
      'Missed was due on 24 Dec',
      'Reminded was due on 25 Dec',
      'Now due today',
      'Tomorrow due tomorrow',
      'In three due in 3 days',
    ])
    assert.deepEqual(await remind('2026-12-27'), ['Tomorrow due today', 'In four due in 3 days'])
  })

  test('a long pause is made up for by 14 days at most', async ({ assert }) => {
    await markDone('2026-01-01')
    await addItem(home, { name: 'Old', nextDueOn: '2026-03-06' })
    await addItem(home, { name: 'Recent', nextDueOn: '2026-03-07' })

    assert.deepEqual(await remind('2026-03-20'), ['Recent was due on 7 Mar'])
  })

  test('cards are reminded of an unpaid bill only', async ({ assert }) => {
    // Statement on the 1st, due on the last day of the month
    const visa = await createAccount({ ...cardFields, name: 'Visa', openingBalance: -5_000 })
    await createAccount({ ...cardFields, name: 'Unused' })
    const pay = (amount: number, date: string) =>
      createEntry(
        {
          type: 'transfer',
          amount,
          date,
          note: null,
          fromAccountId: home.bank.id,
          toAccountId: visa.id,
        },
        memberFor(home.person)
      )

    assert.deepEqual(await remind('2026-02-25'), ['Visa card payment due in 3 days'])
    await pay(2_000, '2026-02-26')
    assert.deepEqual(await remind('2026-02-28'), ['Visa card payment due today'])
    const [first, second] = await Notification.query().orderBy('id')
    assert.containsSubset(first.serialize(), {
      kind: 'card_due',
      accountId: visa.id,
      name: 'Visa',
      amount: 5_000,
      dueOn: '2026-02-28',
    })
    assert.equal(second.amount, 3_000)

    // March's bill is the other 3,000. It is paid, and the card used again.
    await pay(3_000, '2026-03-02')
    await createEntry(
      {
        type: 'expense',
        amount: 900,
        date: '2026-03-03',
        note: null,
        fromAccountId: visa.id,
        categoryId: home.housing.id,
      },
      memberFor(home.person)
    )
    assert.deepEqual(await remind('2026-03-28'), [])
    assert.deepEqual(await remind('2026-03-31'), [])
    // Which is on April's bill
    assert.deepEqual(await remind('2026-04-30'), ['Visa card payment due today'])
  })

  test('a failure halfway leaves the day to be done again', async ({ assert }) => {
    await addItem(home, { name: 'First', nextDueOn: '2026-03-31' })
    await addItem(home, { name: 'Second', nextDueOn: '2026-03-31' })
    await db.rawQuery(`
      create function fail_on_second() returns trigger language plpgsql as $$
      begin
        if new.name = 'Second' then raise exception 'halfway'; end if;
        return new;
      end $$;
      create trigger fail_on_second before insert on notifications
        for each row execute function fail_on_second();
    `)
    assert.deepEqual(await remind('2026-03-31'), [])
    assert.lengthOf(await Notification.all(), 0)
    assert.deepEqual(await doneOn('2026-03-31'), [null])

    await db.rawQuery('drop trigger fail_on_second on notifications')
    assert.deepEqual(await remind('2026-03-31'), ['First due today', 'Second due today'])
  })
})

test.group('Reminders of several households', (group) => {
  let home: Home
  let office: Home

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await household()
    const { household: other, owner } = await createOtherHousehold('Office')
    office = {
      person: owner,
      bank: await createAccount({ userId: owner.id }),
      housing: await createCategory({ householdId: other.id }),
    }
  })

  /** Makes saving a reminder with this name fail, until "repair" */
  async function failOn(name: string) {
    await db.rawQuery(`
      create function fail_on_name() returns trigger language plpgsql as $$
      begin
        if new.name = '${name}' then raise exception 'halfway'; end if;
        return new;
      end $$;
      create trigger fail_on_name before insert on notifications
        for each row execute function fail_on_name();
    `)
    return () => db.rawQuery('drop trigger fail_on_name on notifications')
  }

  const ids = () => [home, office].map(({ person }) => person.currentHouseholdId!)

  test('one that fails stops neither the others nor the cards', async ({ assert }) => {
    const [homeId, officeId] = ids()
    await markDone('2026-03-28')
    await addItem(home, { name: 'Broken', nextDueOn: '2026-03-31' })
    await addItem(office, { name: 'Office rent', nextDueOn: '2026-03-31' })
    await createAccount({ ...cardFields, name: 'Visa', openingBalance: -5_000 })
    const repair = await failOn('Broken')

    assert.deepEqual(await remind('2026-03-31'), [
      'Office rent due today',
      'Visa card payment due today',
    ])
    assert.deepEqual(await doneOn('2026-03-31'), [officeId, null])
    assert.deepEqual(await remind('2026-03-31', '08:01:00'), [])

    // Still broken the next day. Only the one that failed makes up for both.
    assert.deepEqual(await remind('2026-04-01'), [])
    await repair()
    assert.deepEqual(await remind('2026-04-01', '08:01:00'), ['Broken was due on 31 Mar'])
    assert.deepEqual(await doneOn('2026-04-01'), [homeId, officeId, null])
    assert.deepEqual(await doneOn('2026-03-31'), [officeId, null])
  })

  test('cards that fail are made up for without repeating the costs', async ({ assert }) => {
    await addItem(home, { nextDueOn: '2026-03-31' })
    await createAccount({ ...cardFields, name: 'Visa', openingBalance: -5_000 })
    const repair = await failOn('Visa')

    assert.deepEqual(await remind('2026-03-31'), ['Rent due today'])
    assert.deepEqual(await doneOn('2026-03-31'), ids())
    await repair()
    assert.deepEqual(await remind('2026-03-31', '08:01:00'), ['Visa card payment due today'])
  })

  test('each makes up for its own missed days', async ({ assert }) => {
    const [homeId, officeId] = ids()
    const done = (id: number, day: string) =>
      db.table('reminder_days').insert({ household_id: id, day, created_at: new Date() })
    await done(homeId, '2026-03-05')
    await done(officeId, '2026-03-08')
    for (const place of [home, office]) {
      for (const day of ['05', '07', '08', '09']) {
        await addItem(place, { name: `${place.person.id}: ${day}`, nextDueOn: `2026-03-${day}` })
      }
    }

    assert.deepEqual(await remind('2026-03-09'), [
      `${home.person.id}: 07 was due on 7 Mar`,
      `${home.person.id}: 08 was due on 8 Mar`,
      `${home.person.id}: 09 due today`,
      `${office.person.id}: 09 due today`,
    ])
  })

  test('a new one is not reminded of the past', async ({ assert }) => {
    // The others have a pause behind them, which the new one was not in
    await markDone('2026-03-01')
    const { household: added, owner } = await createOtherHousehold('New')
    const createdAt = DateTime.fromISO('2026-03-10T15:00:00+06:00')
    await added.merge({ createdAt }).save()
    const place = {
      person: owner,
      bank: await createAccount({ userId: owner.id }),
      housing: await createCategory({ householdId: added.id }),
    }
    for (const day of ['08', '09', '10', '12', '13']) {
      await addItem(place, { name: `Due ${day}`, nextDueOn: `2026-03-${day}` })
    }

    assert.deepEqual(await remind('2026-03-10', '15:01:00'), [
      'Due 10 due today',
      'Due 13 due in 3 days',
    ])
  })

  test('one made during a pause is reminded of what came after that', async ({ assert }) => {
    await markDone('2026-03-01')
    const { household: added, owner } = await createOtherHousehold('New')
    await added.merge({ createdAt: DateTime.fromISO('2026-03-08T15:00:00+06:00') }).save()
    const place = {
      person: owner,
      bank: await createAccount({ userId: owner.id }),
      housing: await createCategory({ householdId: added.id }),
    }
    for (const day of ['07', '08', '09']) {
      await addItem(place, { name: `Due ${day}`, nextDueOn: `2026-03-${day}` })
    }

    assert.deepEqual(await remind('2026-03-10'), [
      'Due 08 was due on 8 Mar',
      'Due 09 was due on 9 Mar',
    ])
  })

  test('a card whose owner is in two gives one reminder, to them alone', async ({ assert }) => {
    await createPerson()
    await enter(office.person, await Household.findOrFail(home.person.currentHouseholdId))
    const { id } = await createAccount({
      ...cardFields,
      name: 'Visa',
      openingBalance: -5_000,
      userId: office.person.id,
    })

    assert.deepEqual(await remind('2026-03-31'), ['Visa card payment due today'])

    const reminder = await Notification.firstOrFail()
    assert.deepEqual([reminder.accountId, reminder.householdId], [id, null])
    const recipients = await NotificationRecipient.all()
    assert.deepEqual(
      recipients.map(({ userId }) => userId),
      [office.person.id]
    )
  })

  test('when all is done, a run is one query', async ({ assert, cleanup }) => {
    await remind('2026-03-31')
    const queries: string[] = []
    cleanup(emitter.on('db:query', ({ sql }) => void queries.push(sql)))
    // Reports queries only when asked to
    const connection = db.connection()
    connection.debug = true
    cleanup(() => {
      connection.debug = false
    })

    await runReminders(at('2026-03-31', '09:00:00'))

    assert.lengthOf(queries, 1)
  })

  test('a worker that is stopping starts no other', async ({ assert }) => {
    await addItem(home, { nextDueOn: '2026-03-31' })
    assert.lengthOf(await runReminders(at('2026-03-31'), AbortSignal.abort()), 0)
    assert.deepEqual(await doneOn('2026-03-31'), [])
  })
})

/** With the real date, as pushes are only sent on the day of their reminder */
test.group('Reminders by web push', (group) => {
  let home: Home

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  // Before the rollback, which would fail what is still being sent
  group.each.setup(() => () => pushesSettled())
  group.each.setup(async () => {
    home = await household()
  })

  const remindToday = async (day: string) => {
    await addItem(home, { nextDueOn: day })
    const reminders = await runReminders(at(day))
    await pushesSettled()
    return reminders
  }

  test('reach every device, until the day ends', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const devices = [service.device(), service.device()]
    await devices[0].saveFor(home.person)
    await devices[1].saveFor(await createPerson())
    const day = today()

    const [reminder] = await remindToday(day)

    for (const device of devices) {
      const [message, ...others] = device.messages()
      assert.lengthOf(others, 0)
      assert.equal(message.title, 'Rent due today')
      assert.equal(message.tag, `alert-${reminder.id}`)
      const [{ headers }] = device.requests()
      assert.closeTo(Number(headers.ttl), endOfDay(day).diffNow('seconds').seconds, 60)
    }
    assert.lengthOf(await PushDelivery.all(), 0)
  })

  test('a failed one is kept and sent by a later sweep', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const device = service.device()
    await device.saveFor(home.person)
    device.answer(503)

    await remindToday(today())
    assert.lengthOf(await Notification.all(), 1)
    const delivery = await PushDelivery.firstOrFail()
    assert.equal(delivery.expiresAt.toMillis(), endOfDay(today()).toMillis())

    device.answer(201)
    await PushDelivery.query().update({ nextAttemptAt: new Date() })
    await sweepPushes()
    await pushesSettled()
    assert.lengthOf(device.requests(), 2)
    assert.lengthOf(await PushDelivery.all(), 0)
  })
})

/** Committed for real, as these need several connections */
test.group('Reminders, at the same time', (group) => {
  let home: Home

  group.each.setup(async () => {
    home = await household()
    return () => removeAll(home)
  })

  async function assertOne(assert: Assert) {
    assert.lengthOf(await Notification.all(), 1)
    const recipients = await NotificationRecipient.all()
    const people = await User.all()
    assert.lengthOf(recipients, people.length)
    // Once for the household, and once for the cards
    const days = await db.from('reminder_days').orderBy('household_id')
    assert.deepEqual(
      days.map((row) => row.household_id),
      [home.person.currentHouseholdId, null]
    )
  }

  test('two workers make them once', async ({ assert }) => {
    const item = await addItem(home, { nextDueOn: '2026-03-31' })

    // The first waits for the item, and the second for the first
    const blocker = await db.transaction()
    await blocker.from('scheduled_items').where('id', item.id).forUpdate()
    const runs = [runReminders(at('2026-03-31')), runReminders(at('2026-03-31'))]
    await waitForLocks(2)
    await blocker.commit()
    const made = await Promise.all(runs)

    assert.lengthOf(made.flat(), 1)
    await assertOne(assert)
  })

  test('one that is being paid gets none', async ({ assert }) => {
    const item = await addItem(home, { nextDueOn: '2026-01-31' })

    const paying = await db.transaction()
    await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person), { client: paying })
    const run = runReminders(at('2026-01-31'))
    await waitForLocks(1)
    await paying.commit()

    assert.lengthOf(await run, 0)
  })

  test('a delivery that fails leaves the reminder saved', async ({ assert, cleanup }) => {
    await addItem(home, { nextDueOn: '2026-03-31' })
    // Only delivery uses it: saving has its own transaction
    const { findMany } = User
    User.findMany = () => Promise.reject(new Error('Not now'))
    const { rawQuery } = db
    db.rawQuery = () => Promise.reject(new Error('Not now')) as any
    cleanup(() => {
      User.findMany = findMany
      db.rawQuery = rawQuery
    })

    const reminders = await runReminders(at('2026-03-31'))

    User.findMany = findMany
    db.rawQuery = rawQuery
    assert.lengthOf(reminders, 1)
    await assertOne(assert)
    assert.lengthOf(await runReminders(at('2026-03-31', '08:01:00')), 0)
  })
})
