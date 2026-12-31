import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { currentMonth, today } from '#utils/dates'
import { setMonthLimit } from '#services/planning/budget_service'
import { sweepLimitChecks } from '#services/planning/limit_check_service'
import { listNotifications, unreadCount } from '#services/alerts/notification_service'
import { browser } from '#tests/helpers/browser'
import { createAccount, createCategory, createPerson, giveAccess } from '#tests/helpers/ledger'
import { inDefaultHousehold } from '#tests/helpers/households'
import type { HouseholdRef } from '#services/households/member'

/** The household that "createCategory" and "createPerson" use. Set before each test. */
let ours: HouseholdRef

async function inOurHousehold() {
  ours = await inDefaultHousehold()
}

test.group('Limit alerts, over HTTP', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('an expense saved in the app alerts everyone', async ({ assert }) => {
    const [person, other] = [await createPerson(), await createPerson()]
    const cash = await createAccount({ type: 'cash' })
    await giveAccess(cash, person, { spend: true })
    const food = await createCategory({ name: 'Food' })
    await setMonthLimit(ours, food.id, currentMonth(), 1_000_00)
    const visit = browser()
    await visit('/login')
    await visit('/login', { email: person.email, password: 'password' })
    const spend = async (amount: string) => {
      const response = await visit('/transactions', {
        type: 'expense',
        amount,
        date: today(),
        note: '',
        fromAccountId: String(cash.id),
        categoryId: String(food.id),
      })
      assert.equal(response.status, 302)
      await sweepLimitChecks()
    }

    await spend('999.99')
    assert.equal(await unreadCount(other), 0)

    await spend('0.01')
    for (const user of [person, other]) {
      const { items } = await listNotifications(user)
      assert.deepEqual(
        items.map(({ notification: { categoryName, amount, total, createdBy } }) => [
          categoryName,
          amount,
          total,
          createdBy,
        ]),
        [['Food', 1, 1_000_00, person.id]]
      )
    }
  })
})
