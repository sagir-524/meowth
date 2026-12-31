import type Account from '#models/account'
import type Category from '#models/category'
import type User from '#models/user'
import HouseholdMember from '#models/household_member'
import Loan from '#models/loan'
import Notification from '#models/notification'
import ScheduledItem from '#models/scheduled_item'
import ScheduledPayment from '#models/scheduled_payment'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { accountOverview, deleteAccount } from '#services/accounts/account_service'
import { findBalance } from '#services/accounts/balance_service'
import { cardBills } from '#services/accounts/card_bill_service'
import type { Member } from '#services/households/member'
import { deleteEntry } from '#services/ledger/ledger_service'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  updateLoan,
  type NewLoanInput,
} from '#services/loans/loan_service'
import { findLoan, listLoans, loanTotals } from '#services/loans/loan_query_service'
import { runReminders } from '#services/planning/reminder_service'
import { safeToSpend } from '#services/planning/safe_to_spend_service'
import {
  createScheduledItem,
  deleteScheduledItem,
  listScheduledItems,
  markPaid,
  unpaidOccurrences,
  updateScheduledItem,
  type ScheduledItemInput,
} from '#services/planning/scheduled_item_service'
import { costPaidBy } from '#services/planning/scheduled_payment_service'
import { upcoming } from '#services/planning/upcoming_service'
import { createOtherHousehold, createPerson, enter, memberFor } from '#tests/helpers/households'
import {
  cardFields,
  createAccount,
  createCategory,
  giveAccess,
  insertEntry,
  waitForLocks,
} from '#tests/helpers/ledger'
import { NOW } from '#tests/helpers/scheduled'

/**
 * What households plan and owe: scheduled costs and loans, kept apart. What one
 * household tries with a loan of another is in "entry_households.spec.ts".
 */

const NO_COST = 'This scheduled cost no longer exists'

/** 100 paisa, monthly from 31 January 2026 */
const cost = (
  category: Category,
  account: Account | null,
  fields: Partial<ScheduledItemInput> = {}
): ScheduledItemInput => ({
  name: 'Rent',
  amount: 100,
  categoryId: category.id,
  accountId: account?.id ?? null,
  frequency: 'monthly',
  nextDueOn: '2026-01-31',
  note: null,
  ...fields,
})

const paid = (account: Account, dueOn: string, amount = 100) => ({
  dueOn,
  amount,
  date: '2026-02-01',
  fromAccountId: account.id,
})

const lending = (account: Account | null, fields: Partial<NewLoanInput> = {}): NewLoanInput => ({
  person: 'Rahim',
  direction: 'lent',
  amount: 1_000,
  date: '2026-01-01',
  dueOn: null,
  note: null,
  accountId: account?.id ?? null,
  predatesApp: account === null,
  ...fields,
})

const repayment = (account: Account, amount: number) => ({
  amount,
  date: '2026-02-01',
  accountId: account.id,
  note: null,
})

const balanceOf = async ({ id }: Account) => (await findBalance(id))!.balance

const refused = async (write: () => Promise<unknown>) => {
  try {
    await write()
  } catch (error) {
    return error as Error & { constraint?: string }
  }
  throw new Error('Expected a refusal')
}

/** One person in "Home" and in "Other", with an account they use in both */
async function personInBoth() {
  const person = await createPerson()
  const home = memberFor(person)
  const { household, owner } = await createOtherHousehold()
  await enter(person, household)

  return {
    person,
    owner,
    home,
    other: memberFor(person),
    bank: await createAccount({ userId: person.id, openingBalance: 100_000 }),
    housing: await createCategory(),
    otherHousing: await createCategory({ householdId: household.id }),
  }
}

type Strangers = {
  person: User
  owner: User
  mine: Member
  theirs: Member
  bank: Account
  theirBank: Account
  housing: Category
  theirHousing: Category
  item: ScheduledItem
  /** Paid for 31 January, and next due on 28 February */
  theirItem: ScheduledItem
}

/** Two households without a common member, each with a scheduled cost */
async function strangers(): Promise<Strangers> {
  const person = await createPerson()
  const { household, owner } = await createOtherHousehold()
  const mine = memberFor(person)
  const theirs = memberFor(owner)
  const bank = await createAccount({ userId: person.id, openingBalance: 100_000 })
  const theirBank = await createAccount({ userId: owner.id, openingBalance: 100_000 })
  const housing = await createCategory()
  const theirHousing = await createCategory({ householdId: household.id })
  const item = await createScheduledItem(cost(housing, bank), mine, { now: NOW })
  const theirItem = await createScheduledItem(cost(theirHousing, theirBank), theirs, { now: NOW })
  await markPaid(theirItem.id, paid(theirBank, '2026-01-31'), theirs)
  await theirItem.refresh()

  return { person, owner, mine, theirs, bank, theirBank, housing, theirHousing, item, theirItem }
}

test.group('Scheduled costs and loans of two households', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('someone in both sees only the costs of the open one', async ({ assert }) => {
    const { person, home, other, bank, housing, otherHousing } = await personInBoth()
    const once = { frequency: 'once', nextDueOn: '2026-03-20' } as const
    await createScheduledItem(cost(housing, bank, { ...once, name: 'Home rent' }), home, {
      now: NOW,
    })
    const office = cost(otherHousing, bank, { ...once, name: 'Office rent', amount: 700 })
    await createScheduledItem(office, other, { now: NOW })
    // A card belongs to the person, so its bill is in both
    const card = await createAccount({
      ...cardFields,
      userId: person.id,
      openingBalance: -5_000,
      statementDay: 5,
      dueDay: 20,
      createdAt: DateTime.fromISO('2026-03-01T00:00:00Z'),
    })

    for (const [member, name] of [
      [home, 'Home rent'],
      [other, 'Office rent'],
    ] as const) {
      const items = await listScheduledItems(member)
      assert.deepEqual(
        items.map((item) => item.name),
        [name]
      )
      const unpaid = await unpaidOccurrences(member, { to: '2026-12-31' })
      assert.deepEqual(
        unpaid.map(({ item }) => item.name),
        [name]
      )
      const rows = await upcoming(member, { days: 30, now: NOW })
      assert.sameMembers(
        rows.map((row) => row.name),
        [name, card.name]
      )
      // Safe to spend is the person's, so the same from either, with both costs
      const { scheduled, result } = await safeToSpend(member, { now: NOW })
      assert.equal(scheduled, 100 + 700)
      // 100,000 in the bank, and 5,000 owed on the card
      assert.equal(result, 100_000 - 800 - 5_000)
    }
  })

  test('cards of strangers are in no list of bills', async ({ assert }) => {
    const { mine, theirs, owner } = await strangers()
    const card = await createAccount({ ...cardFields, userId: owner.id, dueDay: 20 })
    const period = { from: '2026-03-20', to: '2026-03-20' }

    assert.lengthOf(await cardBills(mine, period), 0)
    for (const household of [theirs, 'all'] as const) {
      const bills = await cardBills(household, period)
      assert.deepEqual(
        bills.map(({ account }) => account.id),
        [card.id]
      )
    }
  })

  test('someone in both sees only the loans of the open one', async ({ assert }) => {
    const { home, other, bank } = await personInBoth()
    const { loan } = await createLoan(lending(bank, { person: 'Rahim' }), home)
    // From before the app, so it has no entry that says where it is
    const old = await createLoan(lending(null, { person: 'Old', direction: 'borrowed' }), home)
    const { loan: theirs } = await createLoan(lending(bank, { person: 'Karim', amount: 30 }), other)
    await addRepayment(loan.id, repayment(bank, 400), home)

    for (const [member, people, totals] of [
      [home, ['Old', 'Rahim'], { owedToUs: 600, owedByUs: 1_000 }],
      [other, ['Karim'], { owedToUs: 30, owedByUs: 0 }],
    ] as const) {
      const loans = await listLoans(member)
      assert.sameMembers(
        loans.map((row) => row.loan.person),
        [...people]
      )
      assert.deepEqual(await loanTotals(member), totals)
    }
    assert.isNull(await findLoan(other, old.loan.id))
    assert.isNotNull(await findLoan(home, old.loan.id))
    assert.isNull(await findLoan(home, theirs.id))
  })

  test('one account used in both keeps one correct balance', async ({ assert }) => {
    const { home, other, bank, housing, otherHousing } = await personInBoth()
    const item = await createScheduledItem(cost(housing, bank), home, { now: NOW })
    const office = await createScheduledItem(cost(otherHousing, bank), other, { now: NOW })

    await markPaid(item.id, paid(bank, '2026-01-31', 2_000), home)
    const { payment } = await markPaid(office.id, paid(bank, '2026-01-31', 300), other)
    const { loan } = await createLoan(lending(bank, { amount: 5_000 }), home)
    await addRepayment(loan.id, repayment(bank, 1_500), home)
    const borrowed = lending(bank, { direction: 'borrowed', amount: 800 })
    const { loan: debt } = await createLoan(borrowed, other)
    await addRepayment(debt.id, repayment(bank, 50), other)

    // 100,000 - 2,000 - 300 - 5,000 + 1,500 + 800 - 50
    assert.equal(await balanceOf(bank), 94_950)
    for (const member of [home, other]) {
      const { accounts } = await accountOverview(member)
      assert.equal(accounts.find((row) => row.account.id === bank.id)!.balance, 94_950)
    }

    // The same person, with the wrong household open
    for (const write of [
      () => markPaid(item.id, paid(bank, '2026-02-28'), other),
      () => updateScheduledItem(item.id, cost(otherHousing, bank), other, { now: NOW }),
      () => deleteScheduledItem(item.id, other),
    ]) {
      const error = await refused(write)
      assert.equal(error.message, NO_COST)
    }
    for (const write of [
      () => addRepayment(loan.id, repayment(bank, 1), other),
      () => updateLoan(loan.id, lending(bank), other),
      () => deleteLoan(loan.id, other),
    ]) {
      const error = await refused(write)
      assert.equal(error.message, 'This loan no longer exists')
    }
    assert.equal(await balanceOf(bank), 94_950)

    // Deleting the expense in its own household makes the date due again there
    assert.isNull(await costPaidBy(home, payment.transactionId!))
    assert.equal(await costPaidBy(other, payment.transactionId!), 'Rent')
    await deleteEntry(payment.transactionId!, other)
    await office.refresh()
    await item.refresh()
    assert.deepEqual([office.nextDueOn, item.nextDueOn], ['2026-01-31', '2026-02-28'])
    assert.equal(await balanceOf(bank), 95_250)
  })

  test("deleting an account clears it from costs of all its owner's households", async ({
    assert,
  }) => {
    const { person, home, other, housing, otherHousing } = await personInBoth()
    const spare = await createAccount({ userId: person.id })
    const items = [
      await createScheduledItem(cost(housing, spare), home, { now: NOW }),
      await createScheduledItem(cost(otherHousing, spare), other, { now: NOW }),
    ]
    assert.deepEqual(
      items.map((item) => item.accountOwnerId),
      [person.id, person.id]
    )

    await deleteAccount(spare.id, home)

    for (const [index, member] of [home, other].entries()) {
      const item = items[index]
      await item.refresh()
      assert.include(item.serialize(), {
        name: 'Rent',
        accountId: null,
        accountOwnerId: null,
        householdId: member.householdId,
      })
      const [listed] = await listScheduledItems(member)
      assert.equal(listed.id, item.id)
    }
  })

  test('changing the usual account changes its owner too', async ({ assert }) => {
    const { owner, person, other, bank, otherHousing } = await personInBoth()
    const theirs = await createAccount({ userId: owner.id })
    await giveAccess(theirs, person, { spend: true })
    const item = await createScheduledItem(cost(otherHousing, bank), other, { now: NOW })

    for (const [account, ownerId] of [
      [theirs, owner.id],
      [null, null],
      [bank, person.id],
    ] as const) {
      await updateScheduledItem(item.id, cost(otherHousing, account), other, { now: NOW })
      await item.refresh()
      assert.deepEqual([item.accountId, item.accountOwnerId], [account?.id ?? null, ownerId])
    }
  })

  test('the reminders are about the costs of every household', async ({ assert }) => {
    const { mine, theirs, housing, theirHousing } = await strangers()
    const due = { frequency: 'once', nextDueOn: '2026-03-15' } as const
    await createScheduledItem(cost(housing, null, { ...due, name: 'Mine' }), mine, { now: NOW })
    const theirCost = cost(theirHousing, null, { ...due, name: 'Theirs' })
    await createScheduledItem(theirCost, theirs, { now: NOW })

    const reminders = await runReminders(NOW)

    assert.sameMembers(
      reminders.map(({ name }) => name),
      ['Mine', 'Theirs']
    )
  })
})

test.group('Scheduled costs and loans of two households, in the database', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  /** In a savepoint, as a failed statement ends the transaction around it */
  async function assertRefused(assert: Assert, constraint: string, write: () => Promise<unknown>) {
    const savepoint = await db.transaction()
    const error = await refused(write).finally(() => savepoint.rollback())
    assert.equal(error.constraint, constraint, error.message)
  }

  test('refuses a scheduled cost with anything of another household', async ({ assert }) => {
    const { person, owner, mine, bank, theirBank, housing, theirHousing } = await strangers()
    const roommate = await createPerson()
    const row: Partial<ScheduledItem> = {
      name: 'Rent',
      amount: 1,
      categoryId: housing.id,
      accountId: bank.id,
      accountOwnerId: person.id,
      frequency: 'monthly',
      anchorOn: '2026-01-31',
      nextDueOn: '2026-01-31',
      householdId: mine.householdId,
      createdBy: person.id,
    }

    for (const [constraint, fields] of [
      ['scheduled_items_category_id_kind_foreign', { categoryId: theirHousing.id }],
      // Someone else than the owner of the account
      ['scheduled_items_account_id_foreign', { accountOwnerId: roommate.id }],
      [
        'scheduled_items_account_owner_member_foreign',
        { accountId: theirBank.id, accountOwnerId: owner.id },
      ],
      ['scheduled_items_creator_member_foreign', { createdBy: owner.id }],
      ['scheduled_items_account_owner_check', { accountOwnerId: null }],
      ['scheduled_items_account_owner_check', { accountId: null }],
    ] as [string, Partial<ScheduledItem>][]) {
      await assertRefused(assert, constraint, () => ScheduledItem.create({ ...row, ...fields }))
    }
    // As it is, it is fine
    await ScheduledItem.create(row)
  })

  test('refuses a payment that links two households', async ({ assert }) => {
    const { person, theirs, bank, housing, item, theirItem } = await strangers()
    const entry = await insertEntry({
      type: 'expense',
      amount: 1,
      date: '2026-02-01',
      createdBy: person.id,
      fromAccountId: bank.id,
      categoryId: housing.id,
    })
    const payment = { dueOn: '2026-02-28', transactionId: entry.id }

    // Whichever household it says, one of the two is not in it
    await assertRefused(assert, 'scheduled_payments_transaction_id_foreign', () =>
      ScheduledPayment.create({
        ...payment,
        scheduledItemId: theirItem.id,
        householdId: theirs.householdId,
      })
    )
    await assertRefused(assert, 'scheduled_payments_scheduled_item_id_foreign', () =>
      ScheduledPayment.create({
        ...payment,
        scheduledItemId: theirItem.id,
        householdId: item.householdId,
      })
    )
    await ScheduledPayment.create({
      ...payment,
      scheduledItemId: item.id,
      householdId: item.householdId,
    })
  })

  test('refuses a loan of a non-member, and entries of another household', async ({ assert }) => {
    const { person, owner, mine, theirs, bank, theirBank } = await strangers()
    const { loan } = await createLoan(lending(theirBank), theirs)
    const { loan: own } = await createLoan(lending(bank), mine)

    await assertRefused(assert, 'loans_creator_member_foreign', () =>
      Loan.create({
        person: 'Rahim',
        direction: 'lent',
        amount: 1,
        date: '2026-01-01',
        householdId: mine.householdId,
        createdBy: owner.id,
      })
    )
    const row = {
      type: 'loan' as const,
      loanPart: 'repayment' as const,
      amount: 1,
      date: '2026-02-01',
      createdBy: person.id,
      toAccountId: bank.id,
    }
    await assertRefused(assert, 'transactions_loan_id_foreign', () =>
      insertEntry({ ...row, loanId: loan.id })
    )
    await insertEntry({ ...row, loanId: own.id })
  })

  test('refuses an alert that links two households', async ({ assert }) => {
    const { person, mine, theirs, housing, theirHousing, item, theirItem } = await strangers()
    const { id: theirEntry } = await Transaction.firstOrFail()
    const limit = {
      kind: 'limit' as const,
      householdId: mine.householdId,
      categoryName: 'Food',
      expenseCategoryName: 'Food',
      amount: 1,
      total: 1,
      limitAmount: 1,
      month: '2026-03',
      createdBy: person.id,
    }
    const due = {
      kind: 'cost_due' as const,
      householdId: mine.householdId,
      name: 'Rent',
      amount: 1,
      dueOn: '2026-03-31',
      madeOn: '2026-03-31',
    }

    for (const [constraint, columns] of [
      ['notifications_category_id_foreign', { ...limit, categoryId: theirHousing.id }],
      ['notifications_transaction_id_foreign', { ...limit, transactionId: theirEntry }],
      ['notifications_scheduled_item_id_foreign', { ...due, scheduledItemId: theirItem.id }],
      [
        'notifications_category_id_foreign',
        { ...limit, categoryId: housing.id, householdId: theirs.householdId },
      ],
    ] as const) {
      await assertRefused(assert, constraint, () => Notification.create(columns))
    }

    // Deleting what it is about clears the link and keeps the household
    const alert = await Notification.create({ ...due, scheduledItemId: item.id })
    await item.delete()
    await alert.refresh()
    assert.deepEqual([alert.scheduledItemId, alert.householdId], [null, mine.householdId])
  })

  test('refuses to move a cost, its payment or a loan to another household', async ({ assert }) => {
    const { mine, theirs, bank, item, theirItem } = await strangers()
    const { loan } = await createLoan(lending(bank), mine)
    const move = (table: string, id: number, householdId: number) =>
      db.from(table).where('id', id).update({ household_id: householdId })
    const payment = await ScheduledPayment.findByOrFail('scheduledItemId', theirItem.id)

    for (const [table, id, household] of [
      ['scheduled_items', item.id, theirs],
      ['scheduled_payments', payment.id, mine],
      ['loans', loan.id, theirs],
    ] as const) {
      const savepoint = await db.transaction()
      const error = await refused(() => move(table, id, household.householdId)).finally(() =>
        savepoint.rollback()
      )
      assert.match(error.constraint!, /_foreign$/, table)
    }
  })

  test('refuses to end the membership of someone with a cost or a loan', async ({ assert }) => {
    const { person } = await personInBoth()
    const housing = await createCategory()
    const home = { id: person.id, householdId: housing.householdId }
    const leave = () =>
      HouseholdMember.query().where({ userId: person.id, householdId: home.householdId }).delete()

    const item = await createScheduledItem(cost(housing, null), home, { now: NOW })
    await assertRefused(assert, 'scheduled_items_creator_member_foreign', leave)
    await item.delete()
    const { loan } = await createLoan(lending(null), home)
    await assertRefused(assert, 'loans_creator_member_foreign', leave)
    await loan.delete()
    await leave()
  })
})

type Attempt = {
  title: string
  message: string
  run: (home: Strangers, options: { client: TransactionClientContract }) => Promise<unknown>
}

/** What "mine" tries with the ids of "theirs". The messages are those for a missing id. */
const attempts: Attempt[] = [
  {
    title: 'changing their cost',
    message: NO_COST,
    run: ({ mine, theirItem, housing, bank }, options) =>
      updateScheduledItem(theirItem.id, cost(housing, bank), mine, { ...options, now: NOW }),
  },
  {
    title: 'deleting their cost',
    message: NO_COST,
    run: ({ mine, theirItem }, options) => deleteScheduledItem(theirItem.id, mine, options),
  },
  {
    title: 'paying their cost',
    message: NO_COST,
    run: ({ mine, theirItem, bank }, options) =>
      markPaid(theirItem.id, paid(bank, '2026-02-28'), mine, options),
  },
  {
    title: 'paying a date of their cost that is paid already',
    message: NO_COST,
    run: ({ mine, theirItem, bank }, options) =>
      markPaid(theirItem.id, paid(bank, '2026-01-31'), mine, options),
  },
  {
    title: 'paying from their account',
    message: 'This account does not exist',
    run: ({ mine, item, theirBank }, options) =>
      markPaid(item.id, paid(theirBank, '2026-01-31'), mine, options),
  },
  {
    title: 'moving a cost to their account',
    message: 'This account does not exist',
    run: ({ mine, item, housing, theirBank }, options) =>
      updateScheduledItem(item.id, cost(housing, theirBank), mine, { ...options, now: NOW }),
  },
  {
    title: 'moving a cost to their category',
    message: 'This category does not exist',
    run: ({ mine, item, bank, theirHousing }, options) =>
      updateScheduledItem(item.id, cost(theirHousing, bank), mine, { ...options, now: NOW }),
  },
]

/* Real transactions, so that locks can be seen from another connection */
test.group('Scheduled costs of two households, refused writes', (group) => {
  const TABLES = ['scheduled_payments', 'scheduled_items', 'transactions', 'accounts']

  group.each.setup(() => async () => {
    for (const table of [...TABLES, 'households', 'users']) await db.from(table).delete()
  })

  async function snapshot() {
    const rows = []
    for (const table of TABLES) rows.push(await db.from(table).select('*').orderBy('id'))

    return rows
  }

  /** Fails at once if anything of the other household is locked, even for reading */
  async function lockTheirs({ householdId, id }: Member) {
    await db.transaction(async (client) => {
      const nowait = (table: string) => client.from(table).select('id').forUpdate().noWait()
      for (const table of ['scheduled_items', 'scheduled_payments', 'transactions', 'categories']) {
        await nowait(table).where('household_id', householdId)
      }
      await nowait('accounts').where('user_id', id)
    })
  }

  test('{title} is refused, changes nothing and locks nothing of theirs')
    .with(attempts)
    .run(async ({ assert }, { message, run }) => {
      const home = await strangers()
      const before = await snapshot()

      // Its own transaction is still open while the locks are looked for
      const client = await db.transaction()
      try {
        const error = await refused(() => run(home, { client }))
        assert.equal(error.message, message)
        await lockTheirs(home.theirs)
      } finally {
        await client.commit()
      }

      assert.deepEqual(await snapshot(), before)
    })

  test('a housemate who tries to delete an account locks none of its costs', async ({ assert }) => {
    const home = await strangers()
    const housemate = await createPerson()
    assert.equal(housemate.currentHouseholdId, home.mine.householdId)

    // Held here, so that a lock on it would have to wait
    const holder = await db.transaction()
    try {
      await holder.from('scheduled_items').where('id', home.item.id).forUpdate()
      const error = await refused(() => deleteAccount(home.bank.id, memberFor(housemate)))
      assert.notMatch(error.message, /lock/)
    } finally {
      await holder.rollback()
    }
    await home.item.refresh()
    assert.equal(home.item.accountId, home.bank.id)
  })

  test('deleting an account waits for a cost that starts to use it, then clears it', async ({
    assert,
  }) => {
    const { mine, housing, person } = await strangers()
    const spare = await createAccount({ userId: person.id })

    const adding = await db.transaction()
    const item = await createScheduledItem(cost(housing, spare), mine, { client: adding, now: NOW })
    const deleting = deleteAccount(spare.id, mine)
    await waitForLocks(1)
    await adding.commit()
    await deleting

    const saved = await ScheduledItem.findOrFail(item.id)
    assert.deepEqual([saved.accountId, saved.accountOwnerId], [null, null])
    assert.lengthOf(await Transaction.query().where('householdId', mine.householdId), 0)
  })
})
