import Account from '#models/account'
import Attachment from '#models/attachment'
import Category from '#models/category'
import HouseholdMember from '#models/household_member'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  accountOverview,
  archiveAccount,
  deleteAccount,
  findAccountOrFail,
  restoreAccount,
  updateAccount,
} from '#services/accounts/account_service'
import { openAttachment, saveWithAttachments } from '#services/attachments/attachment_service'
import { findBalance } from '#services/accounts/balance_service'
import { budgetOverview, setDefaultLimit } from '#services/planning/budget_service'
import { currentMonth, today } from '#utils/dates'
import { membersOf } from '#services/members/household_member_service'
import type { Member } from '#services/members/member'
import { countCash, createEntry, deleteEntry, updateEntry } from '#services/ledger/ledger_service'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  deleteRepayment,
  updateLoan,
  updateRepayment,
} from '#services/loans/loan_service'
import { findLoan } from '#services/loans/loan_query_service'
import {
  categoryTotals,
  compareMonths,
  monthSeries,
  monthTotals,
} from '#services/ledger/report_service'
import { createScheduledItem, updateScheduledItem } from '#services/planning/scheduled_item_service'
import { entryFormOptions, filterOptions } from '#services/ledger/entry_options_service'
import {
  archivedBalanceWarnings,
  findEntryOrFail,
  listEntries,
  recentEntries,
} from '#services/ledger/entry_query_service'
import { readFilters } from '#validators/transaction'
import { createOtherHousehold, createPerson, enter, memberFor } from '#tests/helpers/households'
import {
  createAccount,
  createCategory,
  giveAccess,
  insertEntry,
  loanColumns,
  waitForLocks,
} from '#tests/helpers/ledger'

const all = readFilters({ month: 'all' })
const details = () => ({ date: today(), note: null })

const spend = (fromAccountId: number, categoryId: number, amount: number) => ({
  ...details(),
  type: 'expense' as const,
  amount,
  fromAccountId,
  categoryId,
})
const earn = (toAccountId: number, categoryId: number, amount: number) => ({
  ...details(),
  type: 'income' as const,
  amount,
  toAccountId,
  categoryId,
})
const move = (fromAccountId: number, toAccountId: number, amount: number) => ({
  ...details(),
  type: 'transfer' as const,
  amount,
  fromAccountId,
  toAccountId,
})
const repayment = (accountId: number, amount = 10) => ({ ...details(), accountId, amount })
const lending = (accountId: number | null, amount = 100) => ({
  ...details(),
  person: 'Rahim',
  direction: 'lent' as const,
  amount,
  dueOn: null,
  accountId,
})

const balanceOf = async ({ id }: Account) => (await findBalance(id))!.balance

const refused = async (write: () => Promise<unknown>) => {
  try {
    await write()
  } catch (error) {
    return error as Error & { field?: string; code?: string; constraint?: string }
  }
  throw new Error('Expected a refusal')
}

/** Every table a refused write could have touched */
async function snapshot() {
  const tables = ['transactions', 'accounts', 'attachments', 'loans', 'scheduled_items']
  const rows = []
  for (const table of tables) rows.push(await db.from(table).select('*').orderBy('id'))

  return rows
}

/** One person in "Home" and in "Other", which also has its own owner */
async function personInBoth() {
  const person = await createPerson({ fullName: 'Sagir' })
  const home = memberFor(person)
  const { household, owner } = await createOtherHousehold()
  await enter(person, household)
  const other = memberFor(person)
  const category = (fields: Partial<Category>) =>
    createCategory({ householdId: household.id, ...fields })

  return {
    person,
    owner,
    home,
    other,
    bank: await createAccount({ name: 'City Bank', userId: person.id, openingBalance: 100_000 }),
    food: await createCategory({ name: 'Food' }),
    salary: await createCategory({ name: 'Salary', kind: 'income' }),
    otherFood: await category({ name: 'Food' }),
    otherSalary: await category({ name: 'Salary', kind: 'income' }),
  }
}

/** Two households without a common member. "Theirs" has something of everything. */
async function strangers() {
  const person = await createPerson({ fullName: 'Sagir' })
  const { household, owner } = await createOtherHousehold()
  const mine = memberFor(person)
  const theirs = memberFor(owner)

  const cash = await createAccount({ type: 'cash', userId: person.id, openingBalance: 5_000 })
  const food = await createCategory({ name: 'Food' })
  const theirCash = await createAccount({ type: 'cash', userId: owner.id, openingBalance: 5_000 })
  const theirBank = await createAccount({ userId: owner.id })
  const theirFood = await createCategory({ name: 'Food', householdId: household.id })
  const entry = await createEntry(spend(cash.id, food.id, 100), mine)
  const theirEntry = await createEntry(spend(theirCash.id, theirFood.id, 100), theirs)
  const file = await Attachment.create({
    transactionId: theirEntry.id,
    originalName: 'receipt.jpg',
    mimeType: 'image/jpeg',
    size: 1,
    storagePath: `theirs-${theirEntry.id}`,
    uploadedBy: owner.id,
  })
  const loan = await createLoan({ ...lending(theirCash.id), predatesApp: false }, theirs)
  const oldLoan = await createLoan({ ...lending(null), predatesApp: true }, theirs)
  const theirRepayment = await addRepayment(loan.loan.id, repayment(theirCash.id), theirs)

  return {
    person,
    owner,
    mine,
    theirs,
    cash,
    food,
    entry,
    theirCash,
    theirBank,
    theirFood,
    theirEntry,
    file,
    loan: loan.loan,
    opening: loan.opening!,
    oldLoan: oldLoan.loan,
    theirRepayment,
  }
}

type Strangers = Awaited<ReturnType<typeof strangers>>
type Options = { client?: TransactionClientContract }
type Attempt = {
  title: string
  /** Null for a "row not found" */
  message: string | null
  run: (home: Strangers, options: Options) => Promise<unknown>
}

const NO_ACCOUNT = 'This account does not exist'
const NO_ENTRY = 'This entry no longer exists'
const NO_LOAN = 'This loan no longer exists'
const NO_REPAYMENT = 'This repayment no longer exists'

/** What "mine" tries with the ids of "theirs". The messages are those for a missing id. */
const attempts: Attempt[] = [
  {
    title: 'spending from their account',
    message: NO_ACCOUNT,
    run: ({ mine, theirCash, food }, options) =>
      createEntry(spend(theirCash.id, food.id, 1), mine, options),
  },
  {
    title: 'a transfer to their account',
    message: NO_ACCOUNT,
    run: ({ mine, cash, theirCash }, options) =>
      createEntry(move(cash.id, theirCash.id, 1), mine, options),
  },
  {
    title: 'moving an entry to their account',
    message: NO_ACCOUNT,
    run: ({ mine, entry, theirCash, food }, options) =>
      updateEntry(entry.id, spend(theirCash.id, food.id, 1), mine, options),
  },
  {
    title: 'changing their entry',
    message: NO_ENTRY,
    run: ({ mine, theirEntry, cash, food }, options) =>
      updateEntry(theirEntry.id, spend(cash.id, food.id, 1), mine, options),
  },
  {
    title: 'deleting their entry',
    message: NO_ENTRY,
    run: ({ mine, theirEntry }, options) => deleteEntry(theirEntry.id, mine, options),
  },
  {
    title: 'deleting their loan entry',
    message: NO_ENTRY,
    run: ({ mine, opening }, options) => deleteEntry(opening.id, mine, options),
  },
  {
    title: 'counting their cash',
    message: NO_ACCOUNT,
    run: ({ mine, theirCash }, options) =>
      countCash({ accountId: theirCash.id, countedAmount: 1 }, mine, options),
  },
  {
    title: 'lending from their account',
    message: NO_ACCOUNT,
    run: ({ mine, theirCash }, options) =>
      createLoan({ ...lending(theirCash.id), predatesApp: false }, mine, options),
  },
  {
    title: 'changing their loan',
    message: NO_LOAN,
    run: ({ mine, loan, cash }, options) => updateLoan(loan.id, lending(cash.id), mine, options),
  },
  {
    title: 'deleting their loan',
    message: NO_LOAN,
    run: ({ mine, loan }, options) => deleteLoan(loan.id, mine, options),
  },
  {
    title: 'deleting their loan without entries',
    message: NO_LOAN,
    run: ({ mine, oldLoan }, options) => deleteLoan(oldLoan.id, mine, options),
  },
  {
    title: 'repaying their loan',
    message: NO_LOAN,
    run: ({ mine, loan, cash }, options) =>
      addRepayment(loan.id, repayment(cash.id), mine, options),
  },
  {
    title: 'repaying their loan without entries',
    message: NO_LOAN,
    run: ({ mine, oldLoan, cash }, options) =>
      addRepayment(oldLoan.id, repayment(cash.id), mine, options),
  },
  {
    title: 'changing their repayment',
    message: NO_REPAYMENT,
    run: ({ mine, theirRepayment, cash }, options) =>
      updateRepayment(theirRepayment.id, repayment(cash.id), mine, options),
  },
  {
    title: 'deleting their repayment',
    message: NO_REPAYMENT,
    run: ({ mine, theirRepayment }, options) => deleteRepayment(theirRepayment.id, mine, options),
  },
  {
    title: 'a scheduled cost on their account',
    message: NO_ACCOUNT,
    run: ({ mine, theirCash, food }, options) =>
      createScheduledItem(
        {
          name: 'Rent',
          amount: 1,
          categoryId: food.id,
          accountId: theirCash.id,
          frequency: 'monthly',
          nextDueOn: today(),
          note: null,
        },
        mine,
        options
      ),
  },
  {
    title: 'finding their entry',
    message: null,
    run: ({ mine, theirEntry }) => findEntryOrFail(mine, theirEntry.id),
  },
  {
    title: 'finding their account',
    message: null,
    run: ({ mine, theirCash }) => findAccountOrFail(mine, theirCash.id),
  },
  {
    title: 'changing their account',
    message: null,
    run: ({ mine, theirBank }) =>
      updateAccount(theirBank.id, { name: 'Mine', openingBalance: 1 }, mine),
  },
  {
    title: 'archiving their account',
    message: null,
    run: ({ mine, theirBank }) => archiveAccount(theirBank.id, mine),
  },
  {
    title: 'restoring their account',
    message: null,
    run: ({ mine, theirBank }) => restoreAccount(theirBank.id, mine),
  },
  {
    title: 'deleting their account',
    message: null,
    run: ({ mine, theirBank }) => deleteAccount(theirBank.id, mine),
  },
  {
    title: 'attaching a file to their entry',
    message: 'This entry does not exist',
    run: ({ mine, theirEntry }) =>
      saveWithAttachments(async () => theirEntry, { add: [], removeIds: [] }, mine),
  },
]

test.group('Entries of two households', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('one account in both has one balance, and each reports only its own', async ({ assert }) => {
    const { owner, home, other, bank, food, salary, otherFood, otherSalary } = await personInBoth()
    const theirCash = await createAccount({ type: 'cash', userId: owner.id })
    const month = currentMonth()
    await setDefaultLimit(home, food.id, 25_000)
    await setDefaultLimit(other, otherFood.id, 5_000)

    await createEntry(earn(bank.id, salary.id, 50_000), home)
    await createEntry(spend(bank.id, food.id, 20_000), home)
    await createEntry(earn(bank.id, otherSalary.id, 7_000), other)
    await createEntry(spend(bank.id, otherFood.id, 3_000), other)
    await createEntry(spend(theirCash.id, otherFood.id, 1_000), memberFor(owner))

    // 100,000 + 50,000 - 20,000 + 7,000 - 3,000
    assert.equal(await balanceOf(bank), 134_000)

    for (const { member, category, entries, income, expense, net, limit } of [
      {
        member: home,
        category: food,
        entries: 2,
        income: 50_000,
        expense: 20_000,
        net: 30_000,
        limit: 25_000,
      },
      {
        member: other,
        category: otherFood,
        entries: 3,
        income: 7_000,
        expense: 4_000,
        // Without the 1,000 from the cash of the owner, whose balance is private
        net: 4_000,
        limit: 5_000,
      },
    ]) {
      const list = await listEntries(member, all)
      assert.equal(list.pagination.total, entries)
      assert.lengthOf(list.entries, entries)
      assert.isTrue(list.entries.every((entry) => entry.householdId === member.householdId))
      assert.deepEqual(list.totals, { income, expense })
      assert.lengthOf(await recentEntries(member, 10), entries)

      assert.deepEqual(await monthTotals(member, month), { month, income, expense, net })
      const series = await monthSeries(member, month, 2)
      assert.include(series[1], { income, expense })
      const { total, categories } = await categoryTotals(member, month, 'expense')
      assert.equal(total, expense)
      assert.deepEqual(
        categories.map((row) => [row.categoryId, row.total]),
        [[category.id, expense]]
      )
      const comparison = await compareMonths(member, month, 'income')
      assert.equal(comparison.current, income)

      const budget = await budgetOverview(member, month)
      assert.include(budget.totals, { limit, spent: expense, expense })
      // The person's, over both households, without what the owner spent
      assert.equal(budget.savings.net, 50_000 - 20_000 + 7_000 - 3_000)

      // The same real balance in both
      const { accounts } = await accountOverview(member)
      assert.equal(accounts.find((row) => row.account.id === bank.id)!.balance, 134_000)
    }

    // By account: 2 at home, and 2 of the 3 in the other. The list has those of the
    // other one as well, in the count but not in the totals
    const byAccount = { ...all, accountId: bank.id }
    const atHome = await listEntries(home, byAccount)
    const inOther = await listEntries(other, byAccount)
    assert.deepEqual(
      [atHome, inOther].map((list) => [list.pagination.total, list.totals]),
      [
        [4, { income: 50_000, expense: 20_000 }],
        [4, { income: 7_000, expense: 3_000 }],
      ]
    )
    assert.deepEqual(
      [atHome, inOther].map((list) => [list.entries.length, list.otherEntries.length]),
      [
        [2, 2],
        [2, 2],
      ]
    )
  })

  test('has no entry yet while only the other household does', async ({ assert }) => {
    const { home, other, bank, otherFood } = await personInBoth()
    await createEntry(spend(bank.id, otherFood.id, 1), other)

    const list = await listEntries(home, all)

    assert.isFalse(list.hasAnyEntry)
    const { hasAnyEntry } = await listEntries(other, { ...all, search: 'nothing like this' })
    assert.isTrue(hasAnyEntry)
  })

  test('an entry stays in its household when it is changed', async ({ assert }) => {
    const { owner, home, other, bank, food, otherFood } = await personInBoth()
    const theirCash = await createAccount({ type: 'cash', userId: owner.id })
    const entry = await createEntry(spend(bank.id, otherFood.id, 100), other)

    const error = await refused(() => updateEntry(entry.id, spend(bank.id, food.id, 1), home))
    assert.equal(error.message, NO_ENTRY)

    await updateEntry(entry.id, move(bank.id, theirCash.id, 200), other)
    await entry.refresh()
    assert.include(entry.serialize(), {
      householdId: other.householdId,
      fromOwnerId: bank.userId,
      toOwnerId: owner.id,
    })
    // The side that is no longer used loses its owner too
    await giveAccess(bank, owner, { spend: true })
    await updateEntry(entry.id, spend(theirCash.id, otherFood.id, 300), memberFor(owner))
    await entry.refresh()
    assert.include(entry.serialize(), { fromOwnerId: owner.id, toOwnerId: null })
  })

  test('a cash count expects the real balance, and records in the open household', async ({
    assert,
  }) => {
    const { person, home, other, food } = await personInBoth()
    const cash = await createAccount({ type: 'cash', userId: person.id, openingBalance: 10_000 })
    await createEntry(spend(cash.id, food.id, 4_000), home)

    // 10,000 less the 4,000 spent at home
    const { expected, difference, entry } = await countCash(
      { accountId: cash.id, countedAmount: 5_000 },
      other
    )

    assert.deepEqual([expected, difference], [6_000, -1_000])
    assert.equal(entry!.householdId, other.householdId)
    const category = await Category.findOrFail(entry!.categoryId!)
    assert.equal(category.householdId, other.householdId)
    assert.equal(await balanceOf(cash), 5_000)
    const atHome = await listEntries(home, all)
    assert.deepEqual(atHome.totals, { income: 0, expense: 4_000 })
  })

  test('what another household did decides whether an account can go', async ({ assert }) => {
    const { person, home, other, otherSalary, otherFood } = await personInBoth()
    const spare = await createAccount({ userId: person.id })
    await createEntry(earn(spare.id, otherSalary.id, 500), other)

    // Nothing of it is in the open household
    const { accounts } = await accountOverview(home)
    assert.isTrue(accounts.find((row) => row.account.id === spare.id)!.hasEntries)
    const archiving = await refused(() => archiveAccount(spare.id, home))
    assert.equal(archiving.message, 'Move or spend the remaining balance first')
    const deleting = await refused(() => deleteAccount(spare.id, home))
    assert.match(deleting.message, /only be archived/)

    await createEntry(spend(spare.id, otherFood.id, 500), other)
    const archived = await archiveAccount(spare.id, home)
    assert.isNotNull(archived.archivedAt)
  })

  test('accounts, people and choices are those of the members', async ({ assert }) => {
    const { owner, mine, theirs, theirCash, theirBank, cash, person } = await strangers()

    for (const [member, own, people, count] of [
      [mine, cash, [person.id], 1],
      [theirs, theirCash, [owner.id], 2],
    ] as const) {
      const { accounts } = await accountOverview(member)
      const filters = await filterOptions(member)
      const form = await entryFormOptions(member)
      const lists = [accounts.map((row) => row.account.id), filters.accounts, form.accounts]
      for (const list of lists) {
        const ids = list.map((item) => (typeof item === 'number' ? item : item.id))
        assert.lengthOf(ids, count)
        assert.include(ids, own.id)
      }
      assert.deepEqual(
        filters.people.map(({ id }) => id),
        people
      )
      const members = await membersOf(member)
      assert.deepEqual(
        members.map(({ id }) => id),
        people
      )
      assert.equal(form.ownCashAccountId, own.id)
    }

    await theirBank.merge({ archivedAt: theirBank.createdAt, openingBalance: 700 }).save()
    assert.deepEqual(await archivedBalanceWarnings(mine, [theirBank.id]), [])
    assert.lengthOf(await archivedBalanceWarnings(theirs, [theirBank.id]), 1)
  })

  test('names the owner beside accounts, as two people can use the same name', async ({
    assert,
  }) => {
    const { person, home, bank } = await personInBoth()
    const nameless = await createPerson({ fullName: null, email: 'shanta@example.com' })
    const same = await createAccount({ name: 'City Bank', userId: nameless.id })

    const own = {
      ...{ id: bank.id, name: 'City Bank', type: 'bank', userId: person.id, owner: 'Sagir' },
      canSpend: true,
    }
    const theirs = {
      ...{ id: same.id, userId: nameless.id, owner: 'shanta@example.com' },
      canSpend: false,
    }
    // Private, so that a transfer can go to it, and nothing else is told
    const { accounts } = await entryFormOptions(home)
    assert.deepEqual(accounts, [own, { ...theirs, name: 'Private account', type: null }])
    await giveAccess(same, home, { view: true })
    const { accounts: known } = await entryFormOptions(home)
    assert.deepEqual(known, [own, { ...theirs, name: 'City Bank', type: 'bank' }])
    await same.merge({ archivedAt: same.createdAt, openingBalance: 100 }).save()
    const [warning] = await archivedBalanceWarnings(home, [same.id])
    assert.match(warning, /^"City Bank" \(shanta@example\.com\) is archived but now holds/)
  })

  test('their entries, files and loans cannot be found', async ({ assert }) => {
    const { mine, theirs, theirCash, theirEntry, file, loan, oldLoan } = await strangers()

    const { pagination, entries } = await listEntries(mine, { ...all, accountId: theirCash.id })
    assert.equal(pagination.total, 0)
    assert.lengthOf(entries, 0)
    assert.isNull(await openAttachment(mine, file.id))
    for (const id of [loan.id, oldLoan.id]) {
      assert.isNull(await findLoan(mine, id))
      assert.isNotNull(await findLoan(theirs, id))
    }
    const found = await findEntryOrFail(theirs, theirEntry.id)
    assert.equal(found.id, theirEntry.id)
  })

  test('removing their file does the same as for one that is gone: nothing', async ({ assert }) => {
    const { mine, entry, cash, food, file } = await strangers()
    const save = (removeIds: number[]) =>
      saveWithAttachments(
        (client) => updateEntry(entry.id, spend(cash.id, food.id, 100), mine, { client }),
        { add: [], removeIds },
        mine
      )

    await save([file.id])
    await save([2_147_483_647])

    assert.isNotNull(await Attachment.find(file.id))
  })

  test('refuses an entry of a household that the person is not in', async ({ assert }) => {
    const { owner, mine, theirs, cash, food } = await strangers()
    // As if the membership ended after the request began
    const outsider: Member = { id: owner.id, householdId: mine.householdId }

    const error = await refused(() => createEntry(spend(cash.id, food.id, 1), outsider))

    // Before PostgreSQL has to refuse the creator, as the group below tests
    assert.equal(error.field, 'fromAccountId')
    assert.equal(error.message, 'This account does not exist')
    assert.notEqual(theirs.householdId, mine.householdId)
  })
})

test.group('Entries of two households, in the database', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  /** In a savepoint, as a failed statement ends the transaction around it */
  async function assertRefused(assert: Assert, constraint: string, write: () => Promise<unknown>) {
    const savepoint = await db.transaction()
    const error = await refused(write).finally(() => savepoint.rollback())
    assert.equal(error.constraint, constraint, error.message)
  }

  test('refuses every link to another household', async ({ assert }) => {
    const { person, owner, mine, cash, food, theirCash, theirFood } = await strangers()
    const roommate = await createPerson()
    const bank = await createAccount({ userId: roommate.id })
    const salary = await createCategory({ kind: 'income' })
    const spending = {
      ...details(),
      type: 'expense' as const,
      amount: 1,
      createdBy: person.id,
      fromAccountId: cash.id,
      categoryId: food.id,
    }
    const earning = {
      ...spending,
      type: 'income' as const,
      fromAccountId: null,
      toAccountId: cash.id,
      categoryId: salary.id,
    }
    const lent = { ...spending, type: 'loan' as const, categoryId: null }
    const loan = { ...lent, ...(await loanColumns(person)) }

    for (const [constraint, fields] of [
      // A category of another household
      ['transactions_category_id_type_foreign', { ...spending, categoryId: theirFood.id }],
      // An owner who is a member, but not of this account
      ['transactions_from_account_id_foreign', { ...spending, fromOwnerId: roommate.id }],
      ['transactions_to_account_id_foreign', { ...earning, toOwnerId: roommate.id }],
      // An account of someone who is not a member
      ['transactions_from_owner_member_foreign', { ...spending, fromAccountId: theirCash.id }],
      ['transactions_to_owner_member_foreign', { ...earning, toAccountId: theirCash.id }],
      ['transactions_from_owner_member_foreign', { ...loan, fromAccountId: theirCash.id }],
      // A creator who is not
      [
        'transactions_creator_member_foreign',
        { ...spending, createdBy: owner.id, householdId: mine.householdId },
      ],
      // An account without its owner, and an owner without an account
      ['transactions_from_owner_check', { ...spending, fromOwnerId: null }],
      ['transactions_from_owner_check', { ...earning, fromOwnerId: person.id }],
      ['transactions_to_owner_check', { ...earning, toOwnerId: null }],
      ['transactions_to_owner_check', { ...spending, toOwnerId: person.id }],
    ] as [string, Partial<Transaction>][]) {
      await assertRefused(assert, constraint, () => insertEntry(fields))
    }

    // As they are, all of these are fine
    for (const fields of [spending, earning, loan]) await insertEntry(fields)
    await insertEntry({ ...spending, fromAccountId: bank.id })
  })

  test('refuses to move an entry to another household', async ({ assert }) => {
    const { entry, theirs } = await strangers()

    const error = await refused(() =>
      db.transaction((client) =>
        entry.useTransaction(client).merge({ householdId: theirs.householdId }).save()
      )
    )

    assert.match(error.constraint!, /^transactions_/)
  })

  test('refuses to end the membership of someone with entries', async ({ assert }) => {
    const { person } = await strangers()

    const error = await refused(() =>
      db.transaction((client) =>
        HouseholdMember.query({ client }).where('userId', person.id).delete()
      )
    )

    assert.match(error.constraint!, /^transactions_.*_member_foreign$/)
  })

  test('never gives an account to someone else', async ({ assert }) => {
    const [person, other] = [await createPerson(), await createPerson()]
    const unused = await createAccount({ userId: person.id })

    await assertRefused(assert, 'accounts_owner_unchanged', () =>
      Account.query().where('id', unused.id).update({ user_id: other.id })
    )
    await Account.query().where('id', unused.id).update({ user_id: person.id, name: 'Same' })
  })
})

/* Real transactions, so that locks can be seen from another connection */
test.group('Entries of two households, refused writes', (group) => {
  let home: Strangers

  async function removeAll() {
    for (const table of ['transactions', 'loans', 'scheduled_items', 'accounts']) {
      await db.from(table).delete()
    }
    await db.from('households').delete()
    await db.from('users').delete()
  }

  group.each.setup(() => removeAll)

  /** Fails at once if anything of the other household is locked, even for reading */
  async function lockTheirs() {
    await db.transaction(async (client) => {
      const { theirs } = home
      const { householdId } = theirs
      const nowait = (table: string) => client.from(table).select('id').forUpdate().noWait()
      await nowait('transactions').where('household_id', householdId)
      await nowait('accounts').where('user_id', theirs.id)
      await nowait('categories').where('household_id', householdId)
      await nowait('loans').where('created_by', theirs.id)
    })
  }

  test('{title} is refused, changes nothing and locks nothing of theirs')
    .with(attempts)
    .run(async ({ assert }, { message, run }) => {
      home = await strangers()
      const before = await snapshot()

      // Its own transaction is still open while the locks are looked for
      const client = await db.transaction()
      try {
        const error = await refused(() => run(home, { client }))
        if (message === null) assert.equal(error.code, 'E_ROW_NOT_FOUND', error.message)
        else assert.equal(error.message, message)
        await lockTheirs()
      } finally {
        await client.commit()
      }

      assert.deepEqual(await snapshot(), before)
    })

  test('a scheduled cost cannot be moved to their account', async ({ assert }) => {
    home = await strangers()
    const { mine, food, theirCash } = home
    const input = {
      name: 'Rent',
      amount: 1,
      categoryId: food.id,
      accountId: null,
      frequency: 'monthly' as const,
      nextDueOn: today(),
      note: null,
    }
    const item = await createScheduledItem(input, mine)

    const error = await refused(() =>
      updateScheduledItem(item.id, { ...input, accountId: theirCash.id }, mine)
    )

    assert.equal(error.message, NO_ACCOUNT)
    await item.refresh()
    assert.isNull(item.accountId)
  })

  test('an old loan is repaid only in its own household, without the other waiting for it', async ({
    assert,
  }) => {
    const both = await personInBoth()
    const { loan } = await createLoan({ ...lending(null), predatesApp: true }, both.home)

    const blocker = await db.transaction()
    try {
      await blocker.from('loans').where('id', loan.id).forUpdate()
      const settled = Promise.allSettled([
        addRepayment(loan.id, repayment(both.bank.id), both.home),
        addRepayment(loan.id, repayment(both.bank.id), both.other),
      ])
      // Only the first finds the loan, and waits for its lock
      await waitForLocks(1)
      const refusal = await refused(() =>
        addRepayment(loan.id, repayment(both.bank.id), both.other)
      )
      assert.equal(refusal.message, NO_LOAN)
      await blocker.commit()
      const results = await settled

      assert.deepEqual(
        results.map((result) => (result.status === 'rejected' ? result.reason.message : 'saved')),
        ['saved', NO_LOAN]
      )
    } finally {
      if (!blocker.isCompleted) await blocker.rollback()
    }
    const entries = await Transaction.query().where('loanId', loan.id)
    assert.deepEqual(
      entries.map((entry) => entry.householdId),
      [both.home.householdId]
    )
  })
})
