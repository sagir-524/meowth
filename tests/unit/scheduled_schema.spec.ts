import Loan from '#models/loan'
import Notification from '#models/notification'
import ScheduledItem from '#models/scheduled_item'
import ScheduledPayment from '#models/scheduled_payment'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { cardFields, createAccount, createCategory } from '#tests/helpers/ledger'
import { addItem, household, payment, type Home } from '#tests/helpers/scheduled'
import { markPaid } from '#services/planning/scheduled_item_service'
import { memberFor } from '#tests/helpers/households'

/** Runs in a savepoint, because a failed statement would end the transaction of the test */
async function assertRefused(assert: Assert, constraint: string, write: () => Promise<unknown>) {
  const savepoint = await db.transaction()
  try {
    await write()
  } catch (error) {
    const { constraint: refusedBy, message } = error as Error & { constraint?: string }
    assert.equal(refusedBy, constraint, message)
    return
  } finally {
    await savepoint.rollback()
  }
  assert.fail(`Expected "${constraint}" to refuse this`)
}

test.group('Scheduled tables', (group) => {
  let home: Home

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    home = await household()
  })

  test('refuse items that break the rules', async ({ assert }) => {
    const income = await createCategory({ kind: 'income' })
    const cases: [string, Partial<ScheduledItem>][] = [
      ['scheduled_items_amount_check', { amount: 0 }],
      ['scheduled_items_frequency_check', { frequency: 'daily' as any }],
      ['scheduled_items_next_due_check', { nextDueOn: null }],
      ['scheduled_items_kind_check', { kind: 'income' as any, categoryId: income.id }],
      ['scheduled_items_category_id_kind_foreign', { categoryId: income.id }],
    ]
    for (const [constraint, fields] of cases) {
      await assertRefused(assert, constraint, () =>
        ScheduledItem.create({
          name: 'Rent',
          amount: 1,
          categoryId: home.housing.id,
          frequency: 'monthly',
          anchorOn: '2026-01-31',
          nextDueOn: '2026-01-31',
          householdId: home.person.currentHouseholdId!,
          createdBy: home.person.id,
          ...fields,
        })
      )
    }
  })

  test('refuse a second payment, and losing an expense that pays one', async ({ assert }) => {
    const item = await addItem(home)
    const { payment: saved } = await markPaid(
      item.id,
      payment(home, '2026-01-31'),
      memberFor(home.person)
    )
    const columns = {
      scheduledItemId: item.id,
      householdId: item.householdId,
      dueOn: '2026-01-31',
    }

    await assertRefused(assert, 'scheduled_payments_scheduled_item_id_due_on_unique', () =>
      ScheduledPayment.create(columns)
    )
    await assertRefused(assert, 'scheduled_payments_transaction_id_unique', () =>
      ScheduledPayment.create({
        ...columns,
        dueOn: '2026-02-28',
        transactionId: saved.transactionId,
      })
    )
    await assertRefused(assert, 'scheduled_payments_transaction_id_foreign', () =>
      saved.transaction.delete()
    )
  })

  test('each kind of notification has its own columns', async ({ assert }) => {
    const item = await addItem(home)
    const card = await createAccount(cardFields)
    const limit = {
      kind: 'limit',
      householdId: item.householdId,
      amount: 1,
      categoryName: 'Food',
      expenseCategoryName: 'Food',
      total: 1,
      limitAmount: 1,
      month: '2026-03',
      createdBy: home.person.id,
    } as const
    const reminder = { amount: 1, name: 'Rent', dueOn: '2026-03-31', madeOn: '2026-03-28' }
    const cost = {
      ...reminder,
      kind: 'cost_due',
      householdId: item.householdId,
      scheduledItemId: item.id,
    } as const
    const bill = { ...reminder, kind: 'card_due', accountId: card.id } as const
    const { id: loanId } = await Loan.create({
      person: 'Rahim',
      direction: 'lent',
      amount: 1,
      date: '2026-03-01',
      householdId: item.householdId,
      createdBy: home.person.id,
    })
    const shared = {
      kind: 'loan_shared',
      householdId: item.householdId,
      loanId,
      name: 'Rahim',
      amount: 1,
      outstanding: 1,
      createdBy: home.person.id,
    } as const
    // Nothing is left to pay after the last repayment
    const repaid = { ...shared, kind: 'loan_repaid', outstanding: 0 } as const
    for (const columns of [limit, cost, bill, shared, repaid]) await Notification.create(columns)

    const wrong: Partial<Notification>[] = [
      { ...limit, kind: 'other' as any },
      ...(
        [
          'categoryName',
          'expenseCategoryName',
          'total',
          'limitAmount',
          'month',
          'createdBy',
        ] as const
      ).map((column) => ({ ...limit, [column]: null })),
      { ...limit, householdId: null },
      { ...limit, name: 'Rent' },
      { ...limit, scheduledItemId: item.id },
      { ...cost, householdId: null },
      { ...cost, name: null },
      { ...cost, dueOn: null },
      { ...cost, madeOn: null },
      { ...cost, accountId: card.id },
      { ...cost, total: 1 },
      { ...cost, createdBy: home.person.id },
      { ...cost, categoryId: home.housing.id },
      { ...bill, scheduledItemId: item.id },
      { ...bill, householdId: item.householdId },
      { ...bill, dueOn: null },
      { ...bill, month: '2026-03' },
      ...[limit, cost, bill].flatMap((columns) => [
        { ...columns, loanId },
        { ...columns, outstanding: 1 },
      ]),
      ...[shared, repaid].flatMap((columns) => [
        ...(['householdId', 'loanId', 'name', 'amount', 'outstanding', 'createdBy'] as const).map(
          (column) => ({ ...columns, [column]: null })
        ),
        { ...columns, dueOn: '2026-03-31' },
        { ...columns, madeOn: '2026-03-28' },
        { ...columns, month: '2026-03' },
        { ...columns, categoryName: 'Food' },
        { ...columns, scheduledItemId: item.id },
        { ...columns, accountId: card.id },
        { ...columns, householdName: 'Home' },
        { ...columns, personName: 'Ann' },
      ]),
    ]
    for (const columns of wrong) {
      await assertRefused(assert, 'notifications_shape_check', () => Notification.create(columns))
    }
  })
})
