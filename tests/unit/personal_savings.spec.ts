import type Account from '#models/account'
import type Category from '#models/category'
import type User from '#models/user'
import SavingsTarget from '#models/savings_target'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import { budgetOverview, savingsTarget, setSavingsTarget } from '#services/planning/budget_service'
import type { Member } from '#services/households/member'
import { createEntry, type EntryInput } from '#services/ledger/ledger_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { monthTotals, personalMonthTotals } from '#services/ledger/report_service'
import { safeToSpend } from '#services/planning/safe_to_spend_service'
import {
  createScheduledItem,
  markPaid,
  ownUnpaidOccurrences,
  type ScheduledItemInput,
} from '#services/planning/scheduled_item_service'
import {
  createOtherHousehold,
  createPerson,
  enter,
  memberFor,
  removePeople,
} from '#tests/helpers/households'
import { cardFields, createAccount, createCategory, giveAccess } from '#tests/helpers/ledger'
import { NOW } from '#tests/helpers/scheduled'

/**
 * Safe to spend and savings belong to a person, over all their households. NOW
 * is 15 March 2026.
 */

const MONTH = '2026-03'
const DATE = '2026-03-10'
const during = (month: string) => ({ now: new Date(`${month}-15T06:00:00Z`) })

/**
 * "me" is in "Home" and in "Other". "flatmate" is in Home, and "colleague" owns
 * Other. "stranger" has a household that I am not in.
 */
async function people() {
  const me = await createPerson()
  const home = memberFor(me)
  const flatmate = await createPerson()
  const { household, owner: colleague } = await createOtherHousehold()
  await enter(me, household)
  const other = memberFor(me)
  const { owner: stranger } = await createOtherHousehold('Strangers')

  const account = (owner: User, fields: Partial<Account> = {}) =>
    createAccount({ userId: owner.id, ...fields })

  return {
    me,
    home,
    other,
    flatmate,
    colleague,
    stranger,
    account,
    bank: await account(me, { openingBalance: 100_000 }),
    flatmateBank: await account(flatmate, { openingBalance: 500_000 }),
    colleagueBank: await account(colleague, { openingBalance: 500_000 }),
    strangerBank: await account(stranger, { openingBalance: 500_000 }),
    food: await createCategory({ householdId: home.householdId }),
    salary: await createCategory({ householdId: home.householdId, kind: 'income' }),
    otherFood: await createCategory({ householdId: other.householdId }),
    otherSalary: await createCategory({ householdId: other.householdId, kind: 'income' }),
    strangerFood: await createCategory({ householdId: stranger.currentHouseholdId! }),
  }
}

const cost = (
  member: Member,
  category: Category,
  account: Account | null,
  amount: number,
  fields: Partial<ScheduledItemInput> = {}
) =>
  createScheduledItem(
    {
      name: `Cost of ${amount}`,
      amount,
      categoryId: category.id,
      accountId: account?.id ?? null,
      frequency: 'once',
      nextDueOn: '2026-03-20',
      note: null,
      ...fields,
    },
    member,
    { now: NOW }
  )

const add = (member: Member, entry: Partial<EntryInput>, date = DATE) =>
  createEntry({ date, note: null, ...entry } as EntryInput, member)

const spend = (member: Member, from: Account, category: Category, amount: number, date?: string) =>
  add(member, { type: 'expense', fromAccountId: from.id, categoryId: category.id, amount }, date)

const earn = (member: Member, to: Account, category: Category, amount: number, date?: string) =>
  add(member, { type: 'income', toAccountId: to.id, categoryId: category.id, amount }, date)

test.group('Personal Safe to spend', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  /**
   * Worked out by hand, in paisa. My accounts:
   *
   *   bank     100,000 opening - 4,000 spent in Home - 1,000 spent in Other = 95,000
   *   wallet    20,000 opening                                              = 20,000
   *   cash       3,000 opening + 2,000 earned in Other                      =  5,000
   *   money                                                                  120,000
   *   card      -7,000 opening - 500 spent in Home                 owed        7,500
   *
   * My costs to 31 March: 10,000 from the bank in Home, 6,000 from the card in
   * Other, and 800 without an account in Other: 16,800. April is not counted.
   *
   * Target for March: 25,000.
   *
   * Safe to spend: 120,000 - 16,800 - 7,500 - 25,000 = 70,700
   */
  test('is the same in both households, and nobody else changes it', async ({ assert }) => {
    const all = await people()
    const { me, home, other, flatmate, colleague, account, bank } = all
    await account(me, { type: 'wallet', openingBalance: 20_000 })
    const cash = await account(me, { type: 'cash', openingBalance: 3_000 })
    const card = await account(me, { ...cardFields, openingBalance: -7_000 })
    await account(me, { openingBalance: 999, archivedAt: DateTime.now() })
    await spend(home, bank, all.food, 4_000)
    await spend(other, bank, all.otherFood, 1_000)
    await earn(other, cash, all.otherSalary, 2_000)
    await spend(home, card, all.food, 500)

    await cost(home, all.food, bank, 10_000)
    await cost(other, all.otherFood, card, 6_000)
    await cost(other, all.otherFood, null, 800)
    await cost(home, all.food, bank, 9_999, { nextDueOn: '2026-04-01' })
    await setSavingsTarget(me, 25_000, during(MONTH))

    const expected = {
      money: 120_000,
      scheduled: 16_800,
      cardsOwed: 7_500,
      savings: 25_000,
      result: 70_700,
    }
    assert.deepEqual(await safeToSpend(home, { now: NOW }), expected)
    assert.deepEqual(await safeToSpend(other, { now: NOW }), expected)

    // The money, cards, costs and targets of the others, in my households too
    const theirCard = await account(flatmate, { ...cardFields, openingBalance: -40_000 })
    await earn(memberFor(flatmate), all.flatmateBank, all.salary, 70_000)
    await spend(memberFor(flatmate), theirCard, all.food, 300)
    await cost(memberFor(flatmate), all.food, all.flatmateBank, 11_000)
    await cost(memberFor(colleague), all.otherFood, null, 12_000)
    await setSavingsTarget(flatmate, 1, during(MONTH))
    await setSavingsTarget(colleague, 2, during(MONTH))

    assert.deepEqual(await safeToSpend(home, { now: NOW }), expected)
    assert.deepEqual(await safeToSpend(other, { now: NOW }), expected)
  })

  test('counts a cost by whose account it is, or else who added it', async ({ assert }) => {
    const all = await people()
    const { me, home, other, flatmate, colleague, stranger, bank } = all

    for (const [owned, by] of [
      [bank, memberFor(flatmate)],
      [bank, memberFor(colleague)],
      [all.flatmateBank, home],
      [all.colleagueBank, other],
    ] as const) {
      await giveAccess(owned, by, { spend: true })
    }

    // Mine: my account, added by someone else, in both households
    await cost(memberFor(flatmate), all.food, bank, 1)
    await cost(memberFor(colleague), all.otherFood, bank, 2)
    // Not mine: someone else's account, though I added it
    await cost(home, all.food, all.flatmateBank, 4)
    await cost(other, all.otherFood, all.colleagueBank, 8)
    // Mine: no account, added by me
    await cost(home, all.food, null, 16)
    await cost(other, all.otherFood, null, 32)
    // Not mine: no account, added by another
    await cost(memberFor(flatmate), all.food, null, 64)
    // Not mine: a household I am not in
    await cost(memberFor(stranger), all.strangerFood, all.strangerBank, 128)
    await cost(memberFor(stranger), all.strangerFood, null, 256)

    const unpaid = await ownUnpaidOccurrences(me, { to: '2026-03-31' })

    assert.sameMembers(
      unpaid.map(({ item }) => item.amount),
      [1, 2, 16, 32]
    )
    const { scheduled } = await safeToSpend(me, { now: NOW })
    assert.equal(scheduled, 1 + 2 + 16 + 32)
  })

  test('counts overdue dates, and not what is paid', async ({ assert }) => {
    const all = await people()
    const { me, home, bank } = all
    // 27 February, and 6, 13, 20 and 27 March
    await cost(home, all.food, bank, 100, { frequency: 'weekly', nextDueOn: '2026-02-27' })
    const paid = await cost(home, all.food, null, 1_000)
    await markPaid(
      paid.id,
      { dueOn: '2026-03-20', amount: 1_000, date: DATE, fromAccountId: bank.id },
      home
    )

    const { money, scheduled } = await safeToSpend(me, { now: NOW })

    assert.deepEqual([money, scheduled], [99_000, 500])
  })
})

test.group('Personal net', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('covers my accounts in all households, without transfers and loans', async ({ assert }) => {
    const all = await people()
    const { me, home, other, flatmate, account, bank } = all
    const old = await account(me, { openingBalance: 0 })
    const card = await account(me, { ...cardFields })
    await giveAccess(bank, flatmate, { spend: true })
    await giveAccess(all.flatmateBank, home, { spend: true })
    await giveAccess(all.colleagueBank, other, { spend: true })

    await earn(home, bank, all.salary, 50_000)
    await earn(other, bank, all.otherSalary, 7_000)
    // Recorded by someone else, on my account
    await spend(memberFor(flatmate), bank, all.food, 3_000)
    await spend(other, card, all.otherFood, 2_000)
    await earn(home, old, all.salary, 900)
    await spend(home, old, all.food, 900)
    await old.merge({ archivedAt: DateTime.now() }).save()
    // Not in the month
    await earn(home, bank, all.salary, 11, '2026-02-28')
    await spend(home, bank, all.food, 13, '2026-04-01')
    // Someone else's accounts, also when I record the entry
    await earn(home, all.flatmateBank, all.salary, 40_000)
    await spend(other, all.colleagueBank, all.otherFood, 4_000)
    // Neither income nor spending
    await add(home, {
      type: 'transfer',
      fromAccountId: bank.id,
      toAccountId: all.flatmateBank.id,
      amount: 5_000,
    })
    await add(home, {
      type: 'transfer',
      fromAccountId: all.flatmateBank.id,
      toAccountId: bank.id,
      amount: 6_000,
    })
    const { loan } = await createLoan(
      {
        person: 'Rahim',
        direction: 'lent',
        amount: 8_000,
        date: DATE,
        dueOn: null,
        note: null,
        accountId: bank.id,
        predatesApp: false,
      },
      home
    )
    await addRepayment(loan.id, { amount: 1_000, date: DATE, accountId: bank.id, note: null }, home)

    const expected = {
      month: MONTH,
      income: 50_000 + 7_000 + 900,
      expense: 3_000 + 2_000 + 900,
      net: 52_000,
    }
    assert.deepEqual(await personalMonthTotals(me, MONTH), expected)

    // The screen compares this with the target, whichever household is open
    await setSavingsTarget(me, 50_000, during(MONTH))
    const savings = { target: 50_000, net: 52_000, difference: 2_000, reached: true }
    for (const member of [home, other]) {
      const overview = await budgetOverview(member, MONTH)
      assert.deepEqual(overview.savings, savings)
      // The spending beside it stays the household's
      const { expense } = await monthTotals(member, MONTH)
      assert.equal(overview.totals.expense, expense)
    }
  })

  test('two people have their own targets for the same month', async ({ assert }) => {
    const { me, flatmate, colleague } = await people()
    await setSavingsTarget(me, 100, during(MONTH))
    await setSavingsTarget(flatmate, 200, during(MONTH))
    await setSavingsTarget(me, 300, during(MONTH))

    assert.equal(await savingsTarget(me, MONTH), 300)
    assert.equal(await savingsTarget(flatmate, MONTH), 200)
    assert.isNull(await savingsTarget(colleague, MONTH))

    await setSavingsTarget(flatmate, null, during('2026-04'))
    assert.equal(await savingsTarget(me, '2026-04'), 300)
    assert.isNull(await savingsTarget(flatmate, '2026-04'))
  })
})

/** These use real commits, so they remove what they add */
test.group('Personal savings target, concurrent writes', () => {
  test('one person saving at once makes one row, and leaves the other alone', async ({
    assert,
    cleanup,
  }) => {
    const me = await createPerson({ household: null })
    const another = await createPerson({ household: null })
    // Their targets go with them
    cleanup(() => removePeople(me.id, another.id))
    await setSavingsTarget(another, 7, during(MONTH))
    const amounts = [1_000, 2_000, 3_000, 4_000, 5_000]

    await Promise.all(amounts.map((amount) => setSavingsTarget(me, amount, during(MONTH))))

    const mine = await SavingsTarget.query().where('userId', me.id)
    assert.lengthOf(mine, 1)
    assert.oneOf(mine[0].amount, amounts)
    assert.equal(await savingsTarget(another, MONTH), 7)
  })
})
