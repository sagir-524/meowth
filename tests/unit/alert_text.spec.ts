import { test } from '@japa/runner'
import { alertBody, alertTitle, type AlertMessage } from '#services/alert_text'

const alert: AlertMessage = {
  id: 1,
  categoryId: 1,
  categoryName: 'Food',
  expenseCategoryName: 'Groceries',
  amount: 350_00,
  total: 10_500_00,
  limitAmount: 10_000_00,
  month: '2026-12',
  creatorName: 'Babul',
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
})
