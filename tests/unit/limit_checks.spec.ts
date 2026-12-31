import type User from '#models/user'
import type Account from '#models/account'
import type Category from '#models/category'
import LimitCheck from '#models/limit_check'
import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import UserModel from '#models/user'
import { createServer, type AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import { DateTime } from 'luxon'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import redis from '@adonisjs/redis/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import queue from '@adonisjs/queue/services/main'
import { drivers, Worker } from '@adonisjs/queue'
import CheckLimits from '#jobs/check_limits'
import { clearMonthLimit, setDefaultLimit, setMonthLimit } from '#services/planning/budget_service'
import { archiveCategory, deleteCategory } from '#services/planning/category_service'
import { monthOf } from '#utils/dates'
import {
  countCash,
  createEntry,
  deleteEntry,
  updateEntry,
  type EntryInput,
} from '#services/ledger/ledger_service'
import { runLimitCheck, sweepLimitChecks } from '#services/planning/limit_check_service'
import {
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
  waitForLocks,
  loanColumns,
  insertEntry,
} from '#tests/helpers/ledger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { removePeople, memberFor } from '#tests/helpers/households'

const MONTH = '2026-03'
const OTHER_MONTH = '2026-02'
const PAST = { now: new Date('2026-01-15T06:00:00Z') }

/**
 * Limits in paisa, from January 2026 on:
 *
 *   Food         1,000
 *     Groceries    500
 *     Eating out   300
 *   Transport    none
 *     Bus          200
 */
async function household() {
  // Before the categories, or their household's owner would own the accounts
  const [person, other] = [await createPerson(), await createPerson()]
  const food = await createCategory({ name: 'Food' })
  const transport = await createCategory({ name: 'Transport' })
  const home = {
    person,
    other,
    cash: await createAccount({ type: 'cash', openingBalance: 100_000 }),
    bank: await createAccount(),
    food,
    groceries: await createCategory({ name: 'Groceries', parentId: food.id }),
    eatingOut: await createCategory({ name: 'Eating out', parentId: food.id }),
    transport,
    bus: await createCategory({ name: 'Bus', parentId: transport.id }),
    salary: await createCategory({ name: 'Salary', kind: 'income' }),
  }
  await giveAccess(home.cash, other, { spend: true })
  await setDefaultLimit(memberFor(home.person), food.id, 1_000, PAST)
  await setDefaultLimit(memberFor(home.person), home.groceries.id, 500, PAST)
  await setDefaultLimit(memberFor(home.person), home.eatingOut.id, 300, PAST)
  await setDefaultLimit(memberFor(home.person), home.bus.id, 200, PAST)

  return home
}

type Household = Awaited<ReturnType<typeof household>>

function helpers(home: Household) {
  const expense = (
    category: Category,
    amount: number,
    fields: { date?: string; note?: string; from?: Account } = {}
  ): EntryInput => ({
    type: 'expense',
    amount,
    date: fields.date ?? `${MONTH}-10`,
    note: fields.note ?? null,
    fromAccountId: (fields.from ?? home.cash).id,
    categoryId: category.id,
  })

  return {
    expense,
    spend: (
      category: Category,
      amount: number,
      { person = home.person, ...fields }: { date?: string; person?: User } = {}
    ) => createEntry(expense(category, amount, fields), memberFor(person)),
  }
}

const unfinished = () => LimitCheck.query().whereNull('doneAt').orderBy('id')

/** Does the worker's job, and gives each alert as [category, total, limit] */
async function check() {
  const alerts = []
  for (const { id } of await unfinished()) alerts.push(...(await runLimitCheck(id)))

  return alerts.map((alert) => [alert.categoryName, alert.total, alert.limitAmount])
}

test.group('Limit checks, new expenses', (group) => {
  let home: Household
  let spend: ReturnType<typeof helpers>['spend']

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await household()
    spend = helpers(home).spend
  })

  test('alert from the limit on, each time', async ({ assert }) => {
    await spend(home.bus, 199)
    assert.deepEqual(await check(), [])

    // 199 + 1 is exactly the limit
    await spend(home.bus, 1)
    assert.deepEqual(await check(), [['Bus', 200, 200]])

    await spend(home.bus, 50)
    assert.deepEqual(await check(), [['Bus', 250, 200]])
    await spend(home.bus, 1)
    assert.deepEqual(await check(), [['Bus', 251, 200]])
  })

  test('alert for the category and its parent separately', async ({ assert }) => {
    // Food: 600. Groceries: 0
    await spend(home.food, 600)
    assert.deepEqual(await check(), [])

    // Food: 600 + 350 = 950. Eating out: 350 of 300
    await spend(home.eatingOut, 350)
    assert.deepEqual(await check(), [['Eating out', 350, 300]])

    // Food: 950 + 100 = 1,050. Groceries: 100 of 500
    await spend(home.groceries, 100)
    assert.deepEqual(await check(), [['Food', 1_050, 1_000]])

    // Food: 1,050 + 400 = 1,450. Groceries: 100 + 400 = 500
    await spend(home.groceries, 400)
    assert.deepEqual(await check(), [
      ['Groceries', 500, 500],
      ['Food', 1_450, 1_000],
    ])

    // On the parent itself
    await spend(home.food, 10)
    assert.deepEqual(await check(), [['Food', 1_460, 1_000]])
  })

  test('save what an alert has to say, for everyone', async ({ assert }) => {
    const entry = await spend(home.groceries, 1_200, { person: home.other })
    await check()

    const [own, parent] = await Notification.query().orderBy('id')
    const common = {
      transactionId: entry.id,
      amount: 1_200,
      total: 1_200,
      month: MONTH,
      expenseCategoryName: 'Groceries',
      createdBy: home.other.id,
    }
    assert.containsSubset(own.serialize(), {
      ...common,
      categoryId: home.groceries.id,
      categoryName: 'Groceries',
      limitAmount: 500,
    })
    assert.containsSubset(parent.serialize(), {
      ...common,
      categoryId: home.food.id,
      categoryName: 'Food',
      limitAmount: 1_000,
    })

    const people = await UserModel.query().orderBy('id')
    for (const { id } of [own, parent]) {
      const recipients = await NotificationRecipient.query()
        .where('notificationId', id)
        .orderBy('userId')
      assert.deepEqual(
        recipients.map(({ userId, readAt }) => [userId, readAt]),
        people.map((person) => [person.id, null])
      )
    }
  })

  test('count toward the month of the expense', async ({ assert }) => {
    await spend(home.bus, 150)
    await spend(home.bus, 150, { date: `${OTHER_MONTH}-28` })
    assert.deepEqual(await check(), [])

    await spend(home.bus, 60, { date: `${OTHER_MONTH}-01` })
    assert.deepEqual(await check(), [['Bus', 210, 200]])
    const { month } = await Notification.firstOrFail()
    assert.equal(month, OTHER_MONTH)
  })

  test('use the limit of that month, and none without one', async ({ assert }) => {
    await setMonthLimit(memberFor(home.person), home.bus.id, MONTH, 500)
    await setMonthLimit(memberFor(home.person), home.transport.id, MONTH, 300)
    await spend(home.bus, 300)
    // Bus: 300 of 500. Transport: 300 of 300
    assert.deepEqual(await check(), [['Transport', 300, 300]])

    // No limit at all that month, although Bus has a default
    await setMonthLimit(memberFor(home.person), home.bus.id, MONTH, null)
    await setMonthLimit(memberFor(home.person), home.transport.id, MONTH, null)
    await spend(home.bus, 9_000)
    assert.deepEqual(await check(), [])

    // Back to its default of 200
    await clearMonthLimit(memberFor(home.person), home.bus.id, MONTH)
    await spend(home.bus, 1)
    assert.deepEqual(await check(), [['Bus', 9_301, 200]])
  })

  test('look at the totals and limits when the worker gets to it', async ({ assert }) => {
    const first = await spend(home.bus, 250)
    await updateEntry(first.id, helpers(home).expense(home.bus, 100), memberFor(home.person))
    assert.deepEqual(await check(), [], 'reduced before the check')

    await spend(home.bus, 100)
    await setMonthLimit(memberFor(home.person), home.bus.id, MONTH, 201)
    assert.deepEqual(await check(), [], 'limit raised before the check')

    const deleted = await spend(home.bus, 500)
    await deleteEntry(deleted.id, memberFor(home.person))
    assert.deepEqual(await check(), [], 'deleted before the check')
    assert.lengthOf(await unfinished(), 0)

    const changed = await spend(home.bus, 500)
    await updateEntry(
      changed.id,
      {
        type: 'transfer',
        amount: 500,
        date: `${MONTH}-10`,
        note: null,
        fromAccountId: home.cash.id,
        toAccountId: home.bank.id,
      },
      memberFor(home.person)
    )
    assert.deepEqual(await check(), [], 'no longer an expense')
  })

  test('never come from income, transfers or loans', async ({ assert }) => {
    const details = { amount: 5_000, date: `${MONTH}-10`, note: null }
    const { cash, bank, salary, person } = home
    await createEntry(
      { ...details, type: 'income', toAccountId: cash.id, categoryId: salary.id },
      memberFor(person)
    )
    await createEntry(
      { ...details, type: 'transfer', fromAccountId: cash.id, toAccountId: bank.id },
      memberFor(person)
    )
    await insertEntry({
      ...details,
      type: 'loan',
      fromAccountId: cash.id,
      createdBy: person.id,
      ...(await loanColumns(person)),
    })

    assert.lengthOf(await LimitCheck.all(), 0)
    // And they are in no total
    await spend(home.bus, 199)
    assert.deepEqual(await check(), [])
  })

  test('include the shortfall of a cash count, but not a surplus', async ({ assert }) => {
    const { cash, person } = home
    const surplus = await countCash(
      { accountId: cash.id, countedAmount: 100_400 },
      memberFor(person)
    )
    assert.lengthOf(await LimitCheck.all(), 0)
    assert.equal(surplus.entry!.type, 'income')

    // 100,400 - 100,000 = 400 short
    const { entry } = await countCash(
      { accountId: cash.id, countedAmount: 100_000 },
      memberFor(person)
    )
    await setMonthLimit(memberFor(home.person), entry!.categoryId!, monthOf(entry!.date), 400)
    assert.deepEqual(await check(), [['Unrecorded cash', 400, 400]])
  })
})

test.group('Limit checks, changed expenses', (group) => {
  let home: Household
  let spend: ReturnType<typeof helpers>['spend']
  let expense: ReturnType<typeof helpers>['expense']

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await household()
    ;({ spend, expense } = helpers(home))
  })

  test('alert for a higher amount only', async ({ assert }) => {
    const entry = await spend(home.bus, 150)
    await updateEntry(entry.id, expense(home.bus, 180), memberFor(home.person))
    assert.deepEqual(await check(), [])

    await updateEntry(entry.id, expense(home.bus, 220), memberFor(home.person))
    assert.deepEqual(await check(), [['Bus', 220, 200]])
    await updateEntry(entry.id, expense(home.bus, 221), memberFor(home.person))
    assert.deepEqual(await check(), [['Bus', 221, 200]])

    // Still over the limit, but lower
    await updateEntry(entry.id, expense(home.bus, 210), memberFor(home.person))
    assert.lengthOf(await unfinished(), 0)
  })

  test('note nothing for a change that raises no total', async ({ assert }) => {
    const entry = await spend(home.bus, 500)
    await check()

    const same = [
      expense(home.bus, 500),
      expense(home.bus, 500, { note: 'Return ticket' }),
      expense(home.bus, 500, { date: `${MONTH}-31` }),
      expense(home.bus, 500, { from: home.bank }),
      expense(home.bus, 499),
    ]
    for (const input of same) await updateEntry(entry.id, input, memberFor(home.person))

    assert.lengthOf(await unfinished(), 0)
  })

  test('moved within a parent alert for the new category only', async ({ assert }) => {
    // Food is over its limit before and after: 900 + 400 = 1,300
    await spend(home.food, 900)
    assert.deepEqual(await check(), [])
    const entry = await spend(home.groceries, 400)
    assert.deepEqual(await check(), [['Food', 1_300, 1_000]])

    await updateEntry(entry.id, expense(home.eatingOut, 400), memberFor(home.person))
    assert.deepEqual(await check(), [['Eating out', 400, 300]])

    // Lower, so the total of Food falls to 1,250
    await updateEntry(entry.id, expense(home.groceries, 350), memberFor(home.person))
    await setMonthLimit(memberFor(home.person), home.groceries.id, MONTH, 350)
    assert.deepEqual(await check(), [['Groceries', 350, 350]])

    // Higher, so both rise: Food is 900 + 360
    await updateEntry(entry.id, expense(home.eatingOut, 360), memberFor(home.person))
    assert.deepEqual(await check(), [
      ['Eating out', 360, 300],
      ['Food', 1_260, 1_000],
    ])

    // To the parent itself, which already counted it
    await updateEntry(entry.id, expense(home.food, 360), memberFor(home.person))
    assert.deepEqual(await check(), [])
    // And from the parent to a subcategory
    await updateEntry(entry.id, expense(home.eatingOut, 360), memberFor(home.person))
    assert.deepEqual(await check(), [['Eating out', 360, 300]])
  })

  test('moved to another parent alert for both new limits', async ({ assert }) => {
    await spend(home.food, 900)
    const entry = await spend(home.bus, 500)
    await check()

    // Even when the amount is lower than before
    await updateEntry(entry.id, expense(home.eatingOut, 300), memberFor(home.person))
    assert.deepEqual(await check(), [
      ['Eating out', 300, 300],
      ['Food', 1_200, 1_000],
    ])
  })

  test('moved to another month count toward that month', async ({ assert }) => {
    await spend(home.bus, 100, { date: `${OTHER_MONTH}-10` })
    const entry = await spend(home.bus, 150)
    assert.deepEqual(await check(), [])

    // 100 + 100, lower than the 150 it was in March
    await updateEntry(
      entry.id,
      expense(home.bus, 100, { date: `${OTHER_MONTH}-28` }),
      memberFor(home.person)
    )
    assert.deepEqual(await check(), [['Bus', 200, 200]])
    const { month } = await Notification.firstOrFail()
    assert.equal(month, OTHER_MONTH)
  })

  test('that were income or a transfer before count as new', async ({ assert }) => {
    const { cash, bank, salary, person } = home
    const details = { amount: 900, date: `${MONTH}-10`, note: null }
    const inputs: EntryInput[] = [
      { ...details, type: 'income', toAccountId: cash.id, categoryId: salary.id },
      { ...details, type: 'transfer', fromAccountId: cash.id, toAccountId: bank.id },
    ]
    const totals = []
    for (const input of inputs) {
      const entry = await createEntry(input, memberFor(person))
      // A lower amount than before, which did not count
      await updateEntry(entry.id, expense(home.bus, 250), memberFor(home.person))
      totals.push(...(await check()))
    }

    assert.deepEqual(totals, [
      ['Bus', 250, 200],
      ['Bus', 500, 200],
    ])
  })
})

/** Makes saving an alert for Food fail, until "drop trigger" */
const failOnFood = () =>
  db.rawQuery(`
    create function fail_on_food() returns trigger language plpgsql as $$
    begin
      if new.category_name = 'Food' then raise exception 'halfway'; end if;
      return new;
    end $$;
    create trigger fail_on_food before insert on notifications
      for each row execute function fail_on_food();
  `)

test.group('Limit checks, repeats and leftovers', (group) => {
  let home: Household
  let spend: ReturnType<typeof helpers>['spend']

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await household()
    spend = helpers(home).spend
  })

  test('a job that runs again adds nothing', async ({ assert }) => {
    await spend(home.bus, 200)
    const { id } = await LimitCheck.firstOrFail()

    assert.lengthOf(await runLimitCheck(id), 1)
    assert.lengthOf(await runLimitCheck(id), 0)
    assert.lengthOf(await runLimitCheck(2_147_483_647), 0)
    assert.lengthOf(await Notification.all(), 1)
  })

  test('the database refuses a second alert for a change and a limit', async ({ assert }) => {
    await spend(home.bus, 200)
    await check()
    const alert = await Notification.firstOrFail()
    const { id, ...columns } = alert.$attributes

    const savepoint = await db.transaction()
    let constraint: string | undefined
    try {
      await Notification.create(columns, { client: savepoint })
    } catch (error) {
      constraint = (error as { constraint?: string }).constraint
    } finally {
      await savepoint.rollback()
    }
    assert.equal(constraint, 'notifications_limit_check_id_category_id_unique')
  })

  test('a failure halfway leaves nothing, and a retry alerts once', async ({ assert }) => {
    await spend(home.groceries, 1_000)
    const { id } = await LimitCheck.firstOrFail()

    // Fails on the second alert (Food), after the first and its recipients
    await failOnFood()
    await assert.rejects(() => runLimitCheck(id), /halfway/)
    assert.lengthOf(await Notification.all(), 0)
    assert.lengthOf(await NotificationRecipient.all(), 0)
    assert.lengthOf(await unfinished(), 1)

    await db.rawQuery('drop trigger fail_on_food on notifications')
    await runLimitCheck(id)
    await runLimitCheck(id)
    const alerts = await Notification.query().orderBy('id')
    assert.deepEqual(
      alerts.map((alert) => alert.categoryName),
      ['Groceries', 'Food']
    )
  })

  test('the sweep does what is unfinished, past one that fails', async ({ assert }) => {
    await spend(home.food, 1_000)
    await spend(home.bus, 200)
    await failOnFood()

    await sweepLimitChecks()
    const [only, ...others] = await Notification.all()
    assert.equal(only.categoryName, 'Bus')
    assert.lengthOf(others, 0)

    await db.rawQuery('drop trigger fail_on_food on notifications')
    await sweepLimitChecks()
    await sweepLimitChecks()
    assert.lengthOf(await Notification.all(), 2)
    assert.lengthOf(await unfinished(), 0)
  })

  test('the sweep stops when the worker does', async ({ assert }) => {
    await spend(home.bus, 200)
    await sweepLimitChecks(AbortSignal.abort())
    assert.lengthOf(await unfinished(), 1)
  })

  test('the sweep removes finished checks after 30 days, not their alerts', async ({ assert }) => {
    for (const days of [29, 31]) {
      await spend(home.bus, 200)
      const [row] = await unfinished()
      await runLimitCheck(row.id)
      await LimitCheck.query()
        .where('id', row.id)
        .update({ doneAt: DateTime.now().minus({ days }).toJSDate() })
    }

    await sweepLimitChecks()
    assert.lengthOf(await LimitCheck.all(), 1)
    const alerts = await Notification.query().orderBy('id')
    assert.deepEqual(
      alerts.map((alert) => alert.limitCheckId === null),
      [false, true]
    )
  })

  test('an alert outlives its expense and its category', async ({ assert }) => {
    const entry = await spend(home.bus, 200)
    await check()
    await deleteEntry(entry.id, memberFor(home.person))
    await deleteCategory(memberFor(home.person), home.bus.id)

    const alert = await Notification.firstOrFail()
    assert.containsSubset(alert.serialize(), {
      transactionId: null,
      categoryId: null,
      categoryName: 'Bus',
      amount: 200,
    })
  })

  test('an archived category still alerts', async ({ assert }) => {
    await spend(home.bus, 200)
    await archiveCategory(memberFor(home.person), home.bus.id)
    assert.deepEqual(await check(), [['Bus', 200, 200]])
  })
})

/** Committed for real, as these need several connections or a real commit */
test.group('Limit checks, commits and the queue', (group) => {
  let home: Household
  let spend: ReturnType<typeof helpers>['spend']
  let expense: ReturnType<typeof helpers>['expense']
  const fake = () => queue.fake()
  const jobs = () =>
    fake()
      .getPushedJobs()
      .map(({ job }) => job.payload as { id: number })

  group.each.setup(async () => {
    home = await household()
    ;({ spend, expense } = helpers(home))
    fake().clear()

    return async () => {
      const { person, other, cash, bank, bus, transport, groceries, eatingOut, food, salary } = home
      const people = [person.id, other.id]
      await db.from('notifications').whereIn('created_by', people).delete()
      await db.from('transactions').whereIn('created_by', people).delete()
      for (const row of [bus, transport, groceries, eatingOut, food, salary, cash, bank]) {
        await row.delete()
      }
      await removePeople(...people)
      fake().clear()
    }
  })

  /** Changes how the queue takes jobs, for one test */
  function pushWith(cleanup: (undo: () => void) => void, push: () => Promise<any>) {
    const adapter = fake()
    const original = adapter.pushOn
    adapter.pushOn = push
    cleanup(() => {
      adapter.pushOn = original
    })
  }

  /** Every way of saving an expense still works, and the sweep finds all of it */
  async function assertSavesAndSweeps(assert: Assert) {
    const entry = await spend(home.bus, 200)
    await updateEntry(entry.id, expense(home.bus, 210), memberFor(home.person))
    await countCash({ accountId: home.cash.id, countedAmount: 5 }, memberFor(home.person))
    assert.lengthOf(await unfinished(), 3)

    await sweepLimitChecks()
    assert.lengthOf(await unfinished(), 0)
    // The new expense and the higher amount, both seen as 210 by now
    const alerts = await Notification.all()
    assert.deepEqual(
      alerts.map(({ categoryName, total }) => [categoryName, total]),
      [
        ['Bus', 210],
        ['Bus', 210],
      ]
    )
  }

  /** The dispatch follows the commit, without holding it up */
  async function waitForJobs(count: number) {
    for (let attempt = 0; attempt < 300 && jobs().length < count; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  test('a save queues a job with the id only, once it is committed', async ({ assert }) => {
    const outer = await db.transaction()
    await outer.transaction((client) =>
      createEntry(expense(home.bus, 200), memberFor(home.person), { client })
    )
    // The savepoint is released, but nothing is committed
    assert.lengthOf(jobs(), 0)
    assert.lengthOf(await LimitCheck.all(), 0)

    await outer.commit()
    await waitForJobs(1)
    const { id } = await LimitCheck.firstOrFail()
    assert.deepEqual(jobs(), [{ id }])
    fake().assertPushed(CheckLimits)
  })

  test('a save that is rolled back leaves nothing', async ({ assert }) => {
    await assert.rejects(
      () =>
        db.transaction(async (client) => {
          await createEntry(expense(home.bus, 200), memberFor(home.person), { client })
          throw new Error('changed my mind')
        }),
      /changed my mind/
    )

    // A savepoint that is rolled back, beside a save that stays
    await db.transaction(async (client) => {
      const savepoint = await client.transaction()
      await createEntry(expense(home.bus, 300), memberFor(home.person), { client: savepoint })
      await savepoint.rollback()
      await createEntry(expense(home.bus, 201), memberFor(home.person), { client })
    })

    await waitForJobs(1)
    const checks = await LimitCheck.all()
    assert.lengthOf(checks, 1)
    assert.deepEqual(jobs(), [{ id: checks[0].id }])
  })

  test('two workers at once alert once', async ({ assert }) => {
    const entry = await spend(home.groceries, 1_000)
    const { id } = await LimitCheck.firstOrFail()

    // Both have started, and wait for the same row
    const blocker = await db.transaction()
    await blocker.from('transactions').where('id', entry.id).forUpdate()
    const runs = [runLimitCheck(id), runLimitCheck(id), sweepLimitChecks()]
    await waitForLocks(3)
    await blocker.commit()
    await Promise.all(runs)

    const alerts = await Notification.query().orderBy('id')
    assert.deepEqual(
      alerts.map((alert) => alert.categoryName),
      ['Groceries', 'Food']
    )
    const recipients = await NotificationRecipient.all()
    const people = await UserModel.all()
    assert.lengthOf(recipients, 2 * people.length)
  })

  test('a check and deleting its expense do not deadlock', async ({ assert }) => {
    const entry = await spend(home.bus, 200)
    const { id } = await LimitCheck.firstOrFail()

    const deleting = await db.transaction()
    await deleteEntry(entry.id, memberFor(home.person), { client: deleting })
    const run = runLimitCheck(id)
    await waitForLocks(1)
    await deleting.commit()

    assert.lengthOf(await run, 0)
    assert.lengthOf(await LimitCheck.all(), 0)
  })

  test('of two expenses saved at once, the last to commit sees both', async ({ assert }) => {
    // Neither reaches 200 alone, and neither save can see the other
    const first: TransactionClientContract = await db.transaction()
    const second: TransactionClientContract = await db.transaction()
    await createEntry(expense(home.bus, 120), memberFor(home.person), { client: first })
    await createEntry(expense(home.bus, 130), memberFor(home.other), { client: second })

    await first.commit()
    assert.deepEqual(await check(), [])
    await second.commit()
    assert.deepEqual(await check(), [['Bus', 250, 200]])
    const { createdBy } = await Notification.firstOrFail()
    assert.equal(createdBy, home.other.id)
  })

  test('two expenses committed before either check both alert', async ({ assert }) => {
    await Promise.all([spend(home.bus, 120), spend(home.bus, 130, { person: home.other })])

    assert.deepEqual(await check(), [
      ['Bus', 250, 200],
      ['Bus', 250, 200],
    ])
  })

  test('a queue that refuses jobs does not stop a save', async ({ assert, cleanup }) => {
    pushWith(cleanup, () => Promise.reject(new Error('The queue is down')))
    await assertSavesAndSweeps(assert)
  })

  test('a queue that never answers does not stop a save', async ({ assert, cleanup }) => {
    let pushes = 0
    pushWith(cleanup, () => {
      pushes++
      return new Promise(() => {})
    })
    await assertSavesAndSweeps(assert)
    assert.equal(pushes, 3)
  })

  test('an unreachable Redis does not stop a save', async ({ assert, cleanup }) => {
    // A port that was free a moment ago
    const server = createServer().listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    await new Promise((resolve) => server.close(resolve))

    // The app's own connection settings, which retry forever
    const connection = redis.connection('main').ioConnection.duplicate({ port })
    connection.on('error', () => {})
    cleanup(() => connection.disconnect())
    // The driver only asks the app for its Redis connection
    const container = {
      make: async () => ({ connection: () => ({ ioConnection: connection }) }),
    }
    const factory = await drivers.redis().resolver({ container } as any)
    const adapter = factory()

    let settled = 0
    const original = adapter.pushOn.bind(adapter)
    const queued = fake()
    const pushOn = queued.pushOn
    queued.pushOn = (name, job) => {
      const pushing = Promise.resolve(original(name, job))
      const settle = () => settled++
      pushing.then(settle, settle)
      return pushing
    }
    cleanup(() => {
      queued.pushOn = pushOn
    })

    await assertSavesAndSweeps(assert)
    // The saves did not wait for Redis: the jobs are still trying
    assert.equal(settled, 0)
  })

  test('a worker takes the job from Redis and leaves nothing there', async ({
    assert,
    cleanup,
  }) => {
    // The real adapter, under this suite's own key prefix
    queue.restore()
    const { adapters, ...config } = app.config.get<any>('queue')
    const worker = new Worker({
      ...config,
      autoLoadJobs: false,
      adapters: { redis: await adapters.redis.resolver(app) },
    })
    cleanup(async () => {
      await worker.stop()
      await redis.del('jobs::default::marker')
      queue.fake()
    })

    await spend(home.bus, 200)
    let cycle
    for (let attempt = 0; attempt < 300 && cycle?.type !== 'completed'; attempt++) {
      cycle = await worker.processCycle(['default'])
      if (cycle?.type === 'idle') await new Promise((resolve) => setTimeout(resolve, 10))
    }

    assert.equal(cycle?.type, 'completed')
    assert.lengthOf(await Notification.all(), 1)
    assert.lengthOf(await unfinished(), 0)
    const { keyPrefix } = redis.connection('main').ioConnection.options
    const keys = await redis.keys(`${keyPrefix}jobs::*`)
    assert.deepEqual(
      keys.filter((key) => !key.endsWith('::marker')),
      []
    )
  }).timeout(10_000)
})
