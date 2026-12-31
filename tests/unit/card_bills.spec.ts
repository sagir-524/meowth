import type User from '#models/user'
import type Account from '#models/account'
import type Category from '#models/category'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { cardBills, statementBefore } from '#services/accounts/card_bill_service'
import { createEntry } from '#services/ledger/ledger_service'
import { cardFields, createAccount, createCategory, createPerson } from '#tests/helpers/ledger'
import { memberFor } from '#tests/helpers/households'

test.group('Card bills', (group) => {
  let person: User
  let bank: Account
  let visa: Account
  let food: Category

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    person = await createPerson()
    bank = await createAccount({ openingBalance: 1_000_000 })
    // 10,000 paisa owed before the first entry. Statement on the 5th, due on the 20th
    visa = await createAccount({
      ...cardFields,
      name: 'Visa',
      openingBalance: -10_000,
      statementDay: 5,
      dueDay: 20,
    })
    food = await createCategory()
  })

  const buy = (amount: number, date: string) =>
    createEntry(
      {
        type: 'expense',
        amount,
        date,
        note: null,
        fromAccountId: visa.id,
        categoryId: food.id,
      },
      memberFor(person)
    )
  const pay = (amount: number, date: string) =>
    createEntry(
      {
        type: 'transfer',
        amount,
        date,
        note: null,
        fromAccountId: bank.id,
        toAccountId: visa.id,
      },
      memberFor(person)
    )
  const march = async () => {
    const [bill, ...others] = await cardBills(memberFor(person), {
      from: '2026-03-20',
      to: '2026-03-20',
    })
    if (!bill || others.length > 0) throw new Error('Expected one bill')
    return bill
  }

  test('the statement is the latest before {dueOn}, on day {day}')
    .with([
      { dueOn: '2026-03-20', day: 5, statement: '2026-03-05' },
      { dueOn: '2026-03-05', day: 20, statement: '2026-02-20' },
      { dueOn: '2026-03-05', day: 31, statement: '2026-02-28' },
      { dueOn: '2026-01-10', day: 25, statement: '2025-12-25' },
      // Never the due date itself
      { dueOn: '2026-03-20', day: 20, statement: '2026-02-20' },
      { dueOn: '2026-02-28', day: 31, statement: '2026-01-31' },
    ])
    .run(({ assert }, { dueOn, day, statement }) => {
      assert.equal(statementBefore(dueOn, day), statement)
    })

  test('has what was owed at the end of the statement day', async ({ assert }) => {
    await buy(2_000, '2026-03-05')
    await buy(5_000, '2026-03-06')

    const bill = await march()
    assert.equal(bill.account.id, visa.id)
    assert.equal(bill.statementOn, '2026-03-05')
    // 10,000 + 2,000. The 5,000 is on the next bill.
    assert.equal(bill.billed, 12_000)
    assert.equal(bill.unpaid, 12_000)
  })

  test('counts only what was paid after the statement', async ({ assert }) => {
    // Lowers the bill itself: 10,000 - 1,000
    await pay(1_000, '2026-03-05')
    await pay(4_000, '2026-03-06')

    assert.containsSubset(await march(), { billed: 9_000, unpaid: 5_000 })
    await pay(5_000, '2026-03-19')
    assert.containsSubset(await march(), { billed: 9_000, unpaid: 0 })

    // Bought after the statement, so the card has debt but the bill is paid
    await buy(7_000, '2026-03-10')
    assert.containsSubset(await march(), { billed: 9_000, unpaid: 0 })
    // Paid too much
    await pay(50_000, '2026-03-19')
    assert.containsSubset(await march(), { billed: 9_000, unpaid: 0 })
  })

  test('is nothing on an overpaid card', async ({ assert }) => {
    await pay(15_000, '2026-03-01')
    await buy(8_000, '2026-03-06')

    assert.containsSubset(await march(), { billed: 0, unpaid: 0 })
  })

  test('are given per due date, also in a shorter month, for active cards', async ({ assert }) => {
    await createAccount({ ...cardFields, name: 'Amex', openingBalance: -300, dueDay: 31 })
    await createAccount({ ...cardFields, name: 'Old', dueDay: 20, archivedAt: DateTime.now() })

    const bills = await cardBills(memberFor(person), {
      from: '2026-02-20',
      to: '2026-04-19',
    })
    assert.deepEqual(
      bills.map(({ account, dueOn, statementOn }) => [account.name, dueOn, statementOn]),
      [
        ['Visa', '2026-02-20', '2026-02-05'],
        ['Amex', '2026-02-28', '2026-02-01'],
        ['Visa', '2026-03-20', '2026-03-05'],
        ['Amex', '2026-03-31', '2026-03-01'],
      ]
    )
  })
})
