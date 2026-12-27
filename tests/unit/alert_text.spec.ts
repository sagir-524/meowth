import { test } from '@japa/runner'
import { alertBody, alertTitle, type LimitAlert, type ReminderAlert } from '#services/alert_text'

const alert: LimitAlert = {
  kind: 'limit',
  id: 1,
  householdName: null,
  categoryId: 1,
  categoryName: 'Food',
  expenseCategoryName: 'Groceries',
  amount: 350_00,
  total: 10_500_00,
  limitAmount: 10_000_00,
  month: '2026-12',
  creatorName: 'Babul',
}

const reminder: ReminderAlert = {
  kind: 'cost_due',
  id: 2,
  householdName: null,
  scheduledItemId: 1,
  accountId: null,
  name: 'Rent',
  amount: 15_000_00,
  dueOn: '2026-12-31',
  madeOn: '2026-12-28',
}

test.group('Alert text', () => {
  test('says by how much a limit is passed', ({ assert }) => {
    assert.equal(alertTitle(alert), 'Over the Food limit')
    assert.equal(
      alertBody(alert),
      '৳10,500.00 of ৳10,000.00 spent in December 2026, ৳500.00 over. Babul added ৳350.00 for Groceries.'
    )
  })

  test('says reached when the total is exactly the limit', ({ assert }) => {
    const exact = { ...alert, total: 10_000_00 }

    assert.equal(alertTitle(exact), 'Food limit reached')
    assert.equal(
      alertBody(exact),
      '৳10,000.00 of ৳10,000.00 spent in December 2026. Babul added ৳350.00 for Groceries.'
    )
  })

  test('a reminder made on {madeOn} says "{title}"')
    .with([
      { madeOn: '2026-12-28', title: 'due in 3 days' },
      { madeOn: '2026-12-29', title: 'due in 2 days' },
      { madeOn: '2026-12-30', title: 'due tomorrow' },
      { madeOn: '2026-12-31', title: 'due today' },
      { madeOn: '2027-01-01', title: 'was due on 31 Dec' },
    ])
    .run(({ assert }, { madeOn, title }) => {
      assert.equal(alertTitle({ ...reminder, madeOn }), `Rent ${title}`)
      assert.equal(
        alertTitle({ ...reminder, kind: 'card_due', name: 'Visa', madeOn }),
        `Visa card payment ${title}`
      )
    })

  test('a household is named in the title, and only there', ({ assert }) => {
    for (const [about, title] of [
      [alert, 'Over the Food limit (Home)'],
      [{ ...alert, total: 10_000_00 }, 'Food limit reached (Home)'],
      [reminder, 'Rent due in 3 days (Home)'],
    ] as const) {
      const named = { ...about, householdName: 'Home' }
      assert.equal(alertTitle(named), title)
      assert.equal(alertBody(named), alertBody(about))
    }
  })

  test('a reminder says how much and by when', ({ assert }) => {
    assert.equal(
      alertBody(reminder),
      '৳15,000.00, due on 31 December 2026. Not marked as paid yet.'
    )
    assert.equal(
      alertBody({ ...reminder, kind: 'card_due' }),
      '৳15,000.00 of the bill due on 31 December 2026 is still unpaid.'
    )
  })
})
