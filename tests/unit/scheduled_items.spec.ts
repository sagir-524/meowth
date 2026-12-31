import LimitCheck from '#models/limit_check'
import ScheduledItem from '#models/scheduled_item'
import ScheduledPayment from '#models/scheduled_payment'
import Transaction from '#models/transaction'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import queue from '@adonisjs/queue/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { deleteAccount } from '#services/accounts/account_service'
import { findBalance } from '#services/accounts/balance_service'
import { setMonthLimit } from '#services/planning/budget_service'
import { deleteCategory } from '#services/planning/category_service'
import { deleteEntry, updateEntry } from '#services/ledger/ledger_service'
import { runLimitCheck } from '#services/planning/limit_check_service'
import { categoryTotals, monthTotals } from '#services/ledger/report_service'
import { firstUnpaidDate, unpaidDates } from '#services/planning/scheduled_payment_service'
import {
  createScheduledItem,
  deleteScheduledItem,
  listScheduledItems,
  markPaid,
  unpaidOccurrences,
  updateScheduledItem,
} from '#services/planning/scheduled_item_service'
import { createAccount, createCategory, waitForLocks } from '#tests/helpers/ledger'
import {
  addItem,
  household,
  itemInput,
  NOW,
  payment,
  removeAll,
  type Home,
} from '#tests/helpers/scheduled'
import { memberFor } from '#tests/helpers/households'
import ScheduledItemException from '#exceptions/scheduled_item_exception'
import type { ScheduledItemField } from '#exceptions/scheduled_item_exception'
import CategoryException from '#exceptions/category_exception'

async function assertRefused(
  assert: Assert,
  field: ScheduledItemField,
  message: RegExp,
  write: () => Promise<unknown>
) {
  try {
    await write()
  } catch (error) {
    if (!(error instanceof ScheduledItemException)) throw error
    assert.equal(error.field, field)
    assert.match(error.message, message)
    return
  }
  assert.fail(`Expected "${field}" to be refused`)
}

const nextDue = async ({ id }: ScheduledItem) => {
  const { nextDueOn } = await ScheduledItem.findOrFail(id)
  return nextDueOn
}
const balance = async ({ bank }: Home) => (await findBalance(bank.id))!.balance

test.group('Unpaid due dates', () => {
  const monthly = { anchorOn: '2026-01-31', frequency: 'monthly' } as const
  const paid = (dueOn: string) => ({ dueOn, transactionId: 1 })
  const reopened = (dueOn: string) => ({ dueOn, transactionId: null })

  test('are those without a payment', ({ assert }) => {
    const payments = [paid('2026-01-31'), paid('2026-03-31')]

    assert.equal(firstUnpaidDate(monthly, payments), '2026-02-28')
    assert.deepEqual(unpaidDates(monthly, payments, { to: '2026-05-30' }), [
      '2026-02-28',
      '2026-04-30',
    ])
    assert.deepEqual(unpaidDates(monthly, payments, { from: '2026-04-30', to: '2026-04-30' }), [
      '2026-04-30',
    ])
  })

  test('include a reopened one that the schedule no longer has', ({ assert }) => {
    const payments = [reopened('2025-12-05'), reopened('2026-01-31')]

    assert.equal(firstUnpaidDate(monthly, payments), '2025-12-05')
    assert.deepEqual(unpaidDates(monthly, payments, { to: '2026-02-28' }), [
      '2025-12-05',
      '2026-01-31',
      '2026-02-28',
    ])
    assert.deepEqual(unpaidDates(monthly, payments, { from: '2026-01-01', to: '2026-01-30' }), [])
  })

  test('end with a one-off', ({ assert }) => {
    const once = { anchorOn: '2026-01-31', frequency: 'once' } as const

    assert.equal(firstUnpaidDate(once, []), '2026-01-31')
    assert.isNull(firstUnpaidDate(once, [paid('2026-01-31')]))
    assert.deepEqual(unpaidDates(once, [paid('2026-01-31')], { to: '2030-01-01' }), [])
  })
})

test.group('Scheduled items', (group) => {
  let home: Home

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await household()
  })

  const update = (item: ScheduledItem, fields: Parameters<typeof itemInput>[1]) =>
    updateScheduledItem(item.id, itemInput(home, fields), memberFor(home.person), { now: NOW })

  test('are listed by due date, paid one-offs last', async ({ assert }) => {
    const once = await addItem(home, { name: 'Repair', frequency: 'once' })
    await markPaid(once.id, payment(home, '2026-01-31'), memberFor(home.person))
    await addItem(home, { name: 'Rent', nextDueOn: '2026-04-01' })
    await addItem(home, { name: 'Internet', nextDueOn: '2026-03-20', accountId: null })

    const items = await listScheduledItems(memberFor(home.person))
    assert.deepEqual(
      items.map(({ name, nextDueOn }) => [name, nextDueOn]),
      [
        ['Internet', '2026-03-20'],
        ['Rent', '2026-04-01'],
        ['Repair', null],
      ]
    )
    assert.isNull(items[0].account)
    assert.equal(items[1].account.id, home.bank.id)
    assert.equal(items[1].category.name, 'Housing')
  })

  test('refuse bad input', async ({ assert }) => {
    const income = await createCategory({ kind: 'income', name: 'Salary' })
    const oldCategory = await createCategory({ archivedAt: DateTime.now() })
    const oldAccount = await createAccount({ archivedAt: DateTime.now() })
    const cases: [ScheduledItemField, RegExp, Parameters<typeof itemInput>[1]][] = [
      ['name', /Enter the name/, { name: ' ' }],
      ['name', /100 characters/, { name: 'x'.repeat(101) }],
      ['amount', /greater than zero/, { amount: 0 }],
      ['amount', /greater than zero/, { amount: 1.5 }],
      ['amount', /too large/, { amount: 1_000_000_000_001 }],
      ['frequency', /how often/, { frequency: 'daily' as any }],
      ['nextDueOn', /next due date/, { nextDueOn: null }],
      ['nextDueOn', /next due date/, { nextDueOn: '2026-02-30' }],
      ['nextDueOn', /too long ago/, { nextDueOn: '1026-02-20' }],
      ['nextDueOn', /too far away/, { nextDueOn: '2062-02-20' }],
      ['categoryId', /does not exist/, { categoryId: 2_147_483_648 }],
      ['categoryId', /not an expense category/, { categoryId: income.id }],
      ['categoryId', /is archived/, { categoryId: oldCategory.id }],
      ['accountId', /does not exist/, { accountId: 0 }],
      ['accountId', /is archived/, { accountId: oldAccount.id }],
    ]
    const item = await addItem(home)

    for (const [field, message, fields] of cases) {
      await assertRefused(assert, field, message, () => addItem(home, fields))
      await assertRefused(assert, field, message, () => update(item, fields))
    }
    await assertRefused(assert, 'item', /no longer exists/, () =>
      updateScheduledItem(item.id + 1, itemInput(home), memberFor(home.person))
    )
  })

  test('keep an archived category and account they have', async ({ assert }) => {
    const item = await addItem(home)
    for (const row of [home.bank, home.housing]) {
      await row.merge({ archivedAt: DateTime.now() }).save()
    }

    const { amount } = await update(item, { amount: 16_000 })
    assert.equal(amount, 16_000)
  })

  test('an edit that leaves the date alone keeps the 31st', async ({ assert }) => {
    const item = await addItem(home)
    await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    assert.equal(await nextDue(item), '2026-02-28')

    await update(item, { nextDueOn: '2026-02-28', amount: 16_000, name: 'Flat' })
    await markPaid(item.id, payment(home, '2026-02-28'), memberFor(home.person))
    assert.equal(await nextDue(item), '2026-03-31')
  })

  test('a new date or frequency starts from that date', async ({ assert }) => {
    const item = await addItem(home)
    await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))

    await update(item, { nextDueOn: '2026-03-05' })
    await markPaid(item.id, payment(home, '2026-03-05'), memberFor(home.person))
    assert.equal(await nextDue(item), '2026-04-05')

    await update(item, { nextDueOn: '2026-04-05', frequency: 'weekly' })
    await markPaid(item.id, payment(home, '2026-04-05'), memberFor(home.person))
    assert.equal(await nextDue(item), '2026-04-12')
  })

  test('cannot go back to a date that is paid', async ({ assert }) => {
    const item = await addItem(home)
    await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))

    // Such as from a form that was open while someone else paid
    await assertRefused(assert, 'nextDueOn', /already paid/, () => update(item, {}))
    assert.equal(await nextDue(item), '2026-02-28')
  })

  test('a paid one-off can be edited, and planned again', async ({ assert }) => {
    const item = await addItem(home, { frequency: 'once' })
    await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    assert.isNull(await nextDue(item))

    await update(item, { frequency: 'once', nextDueOn: null, name: 'Repair' })
    assert.isNull(await nextDue(item))
    await assertRefused(assert, 'nextDueOn', /next due date/, () =>
      update(item, { frequency: 'yearly', nextDueOn: null })
    )
    await update(item, { frequency: 'once', nextDueOn: '2026-06-01' })
    assert.equal(await nextDue(item), '2026-06-01')
  })

  test('deleting one keeps its expenses', async ({ assert }) => {
    const item = await addItem(home)
    await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))

    await deleteScheduledItem(item.id, memberFor(home.person))

    assert.lengthOf(await ScheduledItem.all(), 0)
    assert.lengthOf(await ScheduledPayment.all(), 0)
    assert.equal(await balance(home), 85_000)
    const entry = await Transaction.firstOrFail()
    await deleteEntry(entry.id, memberFor(home.person))
    assert.equal(await balance(home), 100_000)
  })

  test('hold on to their category, but not to their account', async ({ assert }) => {
    const item = await addItem(home)

    const refused = await deleteCategory(memberFor(home.person), home.housing.id).catch(
      (error) => error
    )
    assert.instanceOf(refused, CategoryException)
    assert.match(refused.message, /scheduled cost "Rent" uses this category/)

    await deleteAccount(home.bank.id, { ...memberFor(home.person), id: home.bank.userId })
    await item.refresh()
    assert.isNull(item.accountId)
    await assert.rejects(
      () => deleteAccount(home.bank.id, { ...memberFor(home.person), id: home.bank.userId }),
      /not found/i
    )
  })
})

test.group('Marking a scheduled item as paid', (group) => {
  let home: Home

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await household()
  })

  test('records one expense, whatever the bill was', async ({ assert }) => {
    const item = await addItem(home)

    const { payment: saved, alreadyPaid } = await markPaid(
      item.id,
      payment(home, '2026-01-31', { amount: 15_750, date: '2026-02-02' }),
      memberFor(home.person)
    )

    assert.isFalse(alreadyPaid)
    assert.containsSubset(saved.transaction.serialize(), {
      type: 'expense',
      amount: 15_750,
      date: '2026-02-02',
      fromAccountId: home.bank.id,
      toAccountId: null,
      categoryId: home.housing.id,
      note: 'Rent',
      createdBy: home.person.id,
    })
    // 100,000 - 15,750
    assert.equal(await balance(home), 84_250)
    // By the day it was paid, not the day it was due
    assert.containsSubset(await monthTotals(memberFor(home.person), '2026-02'), {
      income: 0,
      expense: 15_750,
    })
    assert.containsSubset(await monthTotals(memberFor(home.person), '2026-01'), { expense: 0 })
    const { categories } = await categoryTotals(memberFor(home.person), '2026-02', 'expense')
    assert.deepEqual(
      categories.map(({ name, total }) => [name, total]),
      [['Housing', 15_750]]
    )
    assert.equal(await nextDue(item), '2026-02-28')
    const { amount } = await ScheduledItem.findOrFail(item.id)
    assert.equal(amount, 15_000)
  })

  test('takes a note, or none', async ({ assert }) => {
    const item = await addItem(home)
    const first = await markPaid(
      item.id,
      payment(home, '2026-01-31', { note: 'January' }),
      memberFor(home.person)
    )
    const second = await markPaid(
      item.id,
      payment(home, '2026-02-28', { note: null }),
      memberFor(home.person)
    )

    assert.equal(first.payment.transaction.note, 'January')
    assert.isNull(second.payment.transaction.note)
  })

  test('a second press later writes nothing', async ({ assert }) => {
    const item = await addItem(home)
    const first = await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    await markPaid(item.id, payment(home, '2026-02-28'), memberFor(home.person))

    const again = await markPaid(
      item.id,
      payment(home, '2026-01-31', { amount: 99, date: '2026-03-01' }),
      memberFor(home.person)
    )

    assert.isTrue(again.alreadyPaid)
    assert.equal(again.payment.id, first.payment.id)
    assert.equal(again.payment.transaction.amount, 15_000)
    assert.lengthOf(await Transaction.all(), 2)
    assert.equal(await nextDue(item), '2026-03-31')
  })

  test('only takes the next due date', async ({ assert }) => {
    const item = await addItem(home)

    for (const dueOn of ['2026-02-28', '2026-01-30', '2025-12-31']) {
      await assertRefused(assert, 'dueOn', /not next due/, () =>
        markPaid(item.id, payment(home, dueOn), memberFor(home.person))
      )
    }
    await assertRefused(assert, 'dueOn', /Choose the due date/, () =>
      markPaid(item.id, payment(home, 'soon'), memberFor(home.person))
    )
    await assertRefused(assert, 'item', /no longer exists/, () =>
      markPaid(item.id + 1, payment(home, '2026-01-31'), memberFor(home.person))
    )
    assert.lengthOf(await Transaction.all(), 0)
  })

  test("gives the ledger's refusals as its own", async ({ assert }) => {
    const item = await addItem(home)
    const pay = (fields: Parameters<typeof payment>[2]) => () =>
      markPaid(item.id, payment(home, '2026-01-31', fields), memberFor(home.person))

    await assertRefused(assert, 'amount', /greater than zero/, pay({ amount: 0 }))
    await assertRefused(assert, 'date', /future/, pay({ date: '9999-01-01' }))
    await assertRefused(assert, 'fromAccountId', /does not exist/, pay({ fromAccountId: 0 }))
    await home.housing.merge({ archivedAt: DateTime.now() }).save()
    await assertRefused(
      assert,
      'item',
      /^"Housing" is archived. Choose another category for this scheduled cost first$/,
      pay({})
    )
    assert.equal(await nextDue(item), '2026-01-31')
  })

  test('counts toward limits', async ({ assert }) => {
    await setMonthLimit(memberFor(home.person), home.housing.id, '2026-02', 15_000)
    const item = await addItem(home)
    await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))

    const check = await LimitCheck.firstOrFail()
    const alerts = await runLimitCheck(check.id)
    assert.deepEqual(
      alerts.map(({ kind, categoryName, total }) => [kind, categoryName, total]),
      [['limit', 'Housing', 15_000]]
    )
  })

  test('is undone by deleting the expense', async ({ assert }) => {
    const item = await addItem(home)
    const first = await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))

    await deleteEntry(first.payment.transactionId!, memberFor(home.person))
    assert.equal(await nextDue(item), '2026-01-31')
    assert.equal(await balance(home), 100_000)

    const second = await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    assert.isFalse(second.alreadyPaid)
    assert.equal(await nextDue(item), '2026-02-28')
    assert.equal(await balance(home), 85_000)
  })

  test('an older one can be undone and paid again without the later one', async ({ assert }) => {
    const item = await addItem(home)
    const january = await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    await markPaid(item.id, payment(home, '2026-02-28'), memberFor(home.person))

    await deleteEntry(january.payment.transactionId!, memberFor(home.person))
    assert.equal(await nextDue(item), '2026-01-31')
    const february = await markPaid(item.id, payment(home, '2026-02-28'), memberFor(home.person))
    assert.isTrue(february.alreadyPaid)

    await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    assert.equal(await nextDue(item), '2026-03-31')
    assert.equal(await balance(home), 70_000)
  })

  test('undone after the schedule was moved, no date is lost', async ({ assert }) => {
    const item = await addItem(home)
    const january = await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    const february = await markPaid(item.id, payment(home, '2026-02-28'), memberFor(home.person))
    await updateScheduledItem(
      item.id,
      itemInput(home, { nextDueOn: '2026-04-05' }),
      memberFor(home.person),
      { now: NOW }
    )

    await deleteEntry(january.payment.transactionId!, memberFor(home.person))
    await deleteEntry(february.payment.transactionId!, memberFor(home.person))
    const unpaid = await unpaidOccurrences(memberFor(home.person), { to: '2026-05-31' })
    assert.deepEqual(
      unpaid.map(({ dueOn }) => dueOn),
      ['2026-01-31', '2026-02-28', '2026-04-05', '2026-05-05']
    )

    for (const dueOn of ['2026-01-31', '2026-02-28', '2026-04-05']) {
      assert.equal(await nextDue(item), dueOn)
      await markPaid(item.id, payment(home, dueOn), memberFor(home.person))
    }
    assert.equal(await nextDue(item), '2026-05-05')

    // A date the person sets by hand replaces what was open
    const { payment: may } = await markPaid(
      item.id,
      payment(home, '2026-05-05'),
      memberFor(home.person)
    )
    await deleteEntry(may.transactionId!, memberFor(home.person))
    await updateScheduledItem(
      item.id,
      itemInput(home, { nextDueOn: '2026-07-01' }),
      memberFor(home.person),
      { now: NOW }
    )
    assert.equal(await nextDue(item), '2026-07-01')
  })

  test('is not undone by editing the expense', async ({ assert }) => {
    const item = await addItem(home)
    const { payment: saved } = await markPaid(
      item.id,
      payment(home, '2026-01-31'),
      memberFor(home.person)
    )

    await updateEntry(
      saved.transactionId!,
      {
        type: 'expense',
        amount: 14_000,
        date: '2026-02-03',
        note: null,
        fromAccountId: home.bank.id,
        categoryId: home.housing.id,
      },
      memberFor(home.person)
    )

    assert.equal(await nextDue(item), '2026-02-28')
    const again = await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    assert.isTrue(again.alreadyPaid)
    assert.equal(await balance(home), 86_000)
  })

  test('can be paid early, and overdue ones in turn', async ({ assert }) => {
    const weekly = await addItem(home, { frequency: 'weekly', nextDueOn: '2026-02-20' })
    // Dated the 1st, before it is due
    await markPaid(weekly.id, payment(home, '2026-02-20'), memberFor(home.person))

    const unpaid = await unpaidOccurrences(memberFor(home.person), {
      from: '2026-03-01',
      to: '2026-03-14',
    })
    assert.deepEqual(
      unpaid.map(({ item, dueOn }) => [item.name, dueOn]),
      [
        ['Rent', '2026-03-06'],
        ['Rent', '2026-03-13'],
      ]
    )
    assert.equal(await nextDue(weekly), '2026-02-27')
  })
})

/** Committed for real, as these need several connections */
test.group('Marking as paid, at the same time', (group) => {
  let home: Home

  group.each.setup(async () => {
    home = await household()
    return async () => {
      await removeAll(home)
      queue.fake().clear()
    }
  })

  test('two presses record one expense', async ({ assert }) => {
    const item = await addItem(home)

    // Both have started, and wait for the same row
    const blocker = await db.transaction()
    await blocker.from('scheduled_items').where('id', item.id).forUpdate()
    const presses = [1, 2, 3].map(() =>
      markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    )
    await waitForLocks(3)
    await blocker.commit()
    const results = await Promise.all(presses)

    assert.lengthOf(
      results.filter(({ alreadyPaid }) => !alreadyPaid),
      1
    )
    assert.lengthOf(new Set(results.map(({ payment: one }) => one.transactionId)), 1)
    assert.lengthOf(await Transaction.all(), 1)
    assert.lengthOf(await LimitCheck.all(), 1)
    assert.equal(await nextDue(item), '2026-02-28')
    assert.equal(await balance(home), 85_000)
  })

  test('a failure after the expense leaves nothing', async ({ assert }) => {
    const item = await addItem(home)

    await assert.rejects(
      () =>
        db.transaction(async (client) => {
          await markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person), { client })
          throw new Error('changed my mind')
        }),
      /changed my mind/
    )

    assert.lengthOf(await Transaction.all(), 0)
    assert.lengthOf(await ScheduledPayment.all(), 0)
    assert.lengthOf(await LimitCheck.all(), 0)
    assert.equal(await nextDue(item), '2026-01-31')
  })

  test('deleting the expense and paying again wait for each other', async ({ assert }) => {
    const item = await addItem(home)
    const { payment: saved } = await markPaid(
      item.id,
      payment(home, '2026-01-31'),
      memberFor(home.person)
    )

    const deleting = await db.transaction()
    await deleteEntry(saved.transactionId!, memberFor(home.person), { client: deleting })
    const press = markPaid(item.id, payment(home, '2026-01-31'), memberFor(home.person))
    await waitForLocks(1)
    await deleting.commit()

    const { alreadyPaid } = await press
    assert.isFalse(alreadyPaid)
    assert.lengthOf(await Transaction.all(), 1)
    assert.equal(await balance(home), 85_000)
  })

  test('deleting the usual account waits for a payment', async ({ assert }) => {
    const other = await createAccount()
    const item = await addItem(home, { accountId: other.id })

    const paying = await db.transaction()
    await markPaid(
      item.id,
      payment(home, '2026-01-31', { fromAccountId: other.id }),
      memberFor(home.person),
      {
        client: paying,
      }
    )
    const deleting = deleteAccount(other.id, { ...memberFor(home.person), id: other.userId })
    await waitForLocks(1)
    await paying.commit()
    await assert.rejects(() => deleting, /only be archived/)

    await db.from('scheduled_items').delete()
    await db.from('transactions').delete()
    await other.delete()
  })

  test('deleting a category waits for a new item in it', async ({ assert }) => {
    const spare = await createCategory({ name: 'Spare' })
    const adding = await db.transaction()
    await createScheduledItem(itemInput(home, { categoryId: spare.id }), memberFor(home.person), {
      client: adding,
      now: NOW,
    })
    const deleting = deleteCategory(memberFor(home.person), spare.id)
    await waitForLocks(1)
    await adding.commit()
    await assert.rejects(() => deleting, /uses this category/)

    await db.from('scheduled_items').delete()
    await spare.delete()
  })
})
