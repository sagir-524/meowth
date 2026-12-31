import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { today } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { createScheduledItem } from '#services/planning/scheduled_item_service'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createOtherHousehold, createPerson, enter, memberFor } from '#tests/helpers/households'
import { createAccount, createCategory } from '#tests/helpers/ledger'
import type User from '#models/user'

/** Safe to spend and savings over HTTP: the person's, whichever household is open */

const TODAY = today()

async function signIn(person: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return visit
}

async function figures(visit: Browser) {
  const dashboard = await inertiaPage(visit, '/dashboard')
  const budgets = await inertiaPage(visit, '/budgets')
  const overview = budgets.props.overview as {
    savings: { target: number | null; net: number; difference: number | null; reached: boolean }
    totals: { expense: number }
  }

  return {
    household: dashboard.props.householdId,
    safe: dashboard.props.safe,
    savings: overview.savings,
    currentTarget: budgets.props.currentTarget,
    householdExpense: overview.totals.expense,
  }
}

test.group('Personal savings and Safe to spend, over HTTP', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('are the same after switching households, and only mine', async ({ assert }) => {
    const me = await createPerson()
    const home = memberFor(me)
    const flatmate = await createPerson()
    const { household } = await createOtherHousehold()
    await enter(me, household)
    const other = memberFor(me)

    const bank = await createAccount({ userId: me.id, openingBalance: 100_000 })
    await createAccount({ userId: flatmate.id, openingBalance: 900_000 })
    const food = await createCategory()
    const salary = await createCategory({ kind: 'income' })
    const otherFood = await createCategory({ householdId: household.id })
    const entry = { date: TODAY, note: null }
    await createEntry(
      { ...entry, type: 'income', toAccountId: bank.id, categoryId: salary.id, amount: 50_000 },
      home
    )
    await createEntry(
      { ...entry, type: 'expense', fromAccountId: bank.id, categoryId: food.id, amount: 3_000 },
      home
    )
    await createEntry(
      {
        ...entry,
        type: 'expense',
        fromAccountId: bank.id,
        categoryId: otherFood.id,
        amount: 2_000,
      },
      other
    )
    for (const [member, category, amount] of [
      [home, food, 100],
      [other, otherFood, 700],
    ] as const) {
      await createScheduledItem(
        {
          name: 'Bill',
          amount,
          categoryId: category.id,
          accountId: bank.id,
          frequency: 'once',
          nextDueOn: TODAY,
          note: null,
        },
        member
      )
    }

    // "Other" is open
    const mine = await signIn(me)
    const theirs = await signIn(flatmate)
    await theirs('/dashboard')
    await theirs('/budgets/savings', { amount: '10' }, 'PUT', '/budgets')
    const theirsBefore = await figures(theirs)
    await inertiaPage(mine, '/budgets')
    await mine('/budgets/savings', { amount: '300' }, 'PUT', '/budgets')

    const inOther = await figures(mine)
    await me.merge({ currentHouseholdId: home.householdId }).save()
    const inHome = await figures(mine)

    assert.deepEqual([inOther.household, inHome.household], [household.id, home.householdId])
    assert.deepEqual([inOther.householdExpense, inHome.householdExpense], [2_000, 3_000])
    for (const page of [inOther, inHome]) {
      // 100,000 + 50,000 - 5,000 = 145,000, minus 800 of costs and the target of 30,000
      assert.deepEqual(page.safe, {
        money: 145_000,
        scheduled: 800,
        cardsOwed: 0,
        savings: 30_000,
        result: 114_200,
      })
      assert.deepEqual(page.savings, {
        target: 30_000,
        net: 45_000,
        difference: 15_000,
        reached: true,
      })
      assert.equal(page.currentTarget, 30_000)
    }

    // Changing mine, and removing it, leaves the flatmate's as it was
    await mine('/budgets/savings', { amount: '1' }, 'PUT', '/budgets')
    const changed = await figures(mine)
    assert.equal(changed.currentTarget, 100)
    assert.deepEqual(await figures(theirs), theirsBefore)
    await mine('/budgets/savings', {}, 'DELETE', '/budgets')
    const removed = await figures(mine)
    assert.isNull(removed.currentTarget)
    assert.deepEqual(await figures(theirs), theirsBefore)
    assert.equal(theirsBefore.currentTarget, 1_000)
  })
})
