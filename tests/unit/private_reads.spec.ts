import type Account from '#models/account'
import type User from '#models/user'
import Attachment from '#models/attachment'
import Loan from '#models/loan'
import NotificationRecipient from '#models/notification_recipient'
import PushDelivery from '#models/push_delivery'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import { monthRange } from '#utils/dates'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { hasHiddenAccounts, type Rights } from '#services/access/account_access_service'
import {
  canSeeEntry,
  canSeeLoan,
  onlyVisibleEntries,
  loansVisibleTo,
  onlyVisibleLoans,
  viewersOfLoan,
} from '#services/access/visibility_service'
import { saveWithAttachments } from '#services/attachments/attachment_service'
import { accountOverview } from '#services/accounts/account_service'
import { accountSummaries } from '#services/accounts/balance_service'
import { budgetOverview, setMonthLimit } from '#services/planning/budget_service'
import { cardBills } from '#services/accounts/card_bill_service'
import { categoryOverview, deleteCategory } from '#services/planning/category_service'
import type { Member } from '#services/members/member'
import { createEntry, updateEntry, type EntryInput } from '#services/ledger/ledger_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { findLoan, listLoans, loanTotals } from '#services/loans/loan_query_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import { listNotifications, unreadCount } from '#services/alerts/notification_service'
import { pushesSettled, startPushes } from '#services/alerts/push_delivery_service'
import { runReminders } from '#services/planning/reminder_service'
import {
  categoryTotals,
  compareMonths,
  compareTotals,
  monthSeries,
  monthTotals,
  seriesAndTotals,
} from '#services/ledger/report_service'
import { safeToSpend } from '#services/planning/safe_to_spend_service'
import {
  entriesQuery,
  findEntryOrFail,
  listEntries,
  PER_PAGE,
  recentEntries,
} from '#services/ledger/entry_query_service'
import { loadDetails } from '#services/ledger/entry_details_service'
import { upcoming } from '#services/planning/upcoming_service'
import { readFilters } from '#validators/transaction'
import {
  createOtherHousehold,
  createPerson,
  enter,
  leave,
  memberFor,
} from '#tests/helpers/households'
import { cardFields, createAccount, createCategory, giveAccess } from '#tests/helpers/ledger'
import { fakePushService } from '#tests/helpers/push'
import { NOW } from '#tests/helpers/scheduled'

/**
 * What the services give a member who cannot see the balance of an account. That no
 * page sends more than this is in "tests/functional/privacy.spec.ts".
 */

const MONTH = '2026-03'
const DAY = `${MONTH}-10`
const all = readFilters({ month: 'all' })
const NOTHING: Rights = { view: false, spend: false, manage: false }

const entry = (
  type: EntryInput['type'],
  amount: number,
  ids: { from?: Account; to?: Account; category?: { id: number } },
  date = DAY
) =>
  ({
    ...{ type, amount, date, note: null },
    ...{ fromAccountId: ids.from?.id, toAccountId: ids.to?.id, categoryId: ids.category?.id },
  }) as EntryInput

const lending = (account: Account | null, amount = 1_000) => ({
  ...{ person: 'Rahim', direction: 'lent' as const, amount, date: DAY, dueOn: null, note: null },
  ...{ accountId: account?.id ?? null, predatesApp: account === null },
})
const repaying = (account: Account, amount: number) => ({
  ...{ amount, date: DAY, accountId: account.id, note: null },
})

/**
 * Two people in "Home" and in "Other", with "Home" open. In paisa, this March:
 *
 * The owner's bank earned 50,000, paid 7,000 for food and gave 3,000 to their purse.
 * The guest's account earned 20,000 and paid 4,000 for food. The guest also recorded
 * 600 of income on the owner's bank. So all earned 70,600, and all spent 11,000.
 *
 * In February the bank earned 30,000 and paid 2,000.
 */
async function home() {
  const owner = await createPerson({ fullName: 'Owner' })
  const guest = await createPerson({ fullName: 'Guest' })
  const [asOwner, asGuest] = [memberFor(owner), memberFor(guest)]
  const bank = await createAccount({ name: 'Bank', userId: owner.id, openingBalance: 100_000 })
  const purse = await createAccount({ name: 'Purse', type: 'cash', userId: owner.id })
  const own = await createAccount({ name: 'Own', userId: guest.id, openingBalance: 9_000 })
  const food = await createCategory({ name: 'Food' })
  const salary = await createCategory({ name: 'Salary', kind: 'income' })
  const bonus = await createCategory({ name: 'Bonus', kind: 'income', parentId: salary.id })

  await createEntry(entry('income', 30_000, { to: bank, category: salary }, '2026-02-10'), asOwner)
  await createEntry(entry('expense', 2_000, { from: bank, category: food }, '2026-02-10'), asOwner)
  const income = await createEntry(entry('income', 50_000, { to: bank, category: bonus }), asOwner)
  await createEntry(entry('expense', 7_000, { from: bank, category: food }), asOwner)
  await createEntry(entry('transfer', 3_000, { from: bank, to: purse }), asOwner)
  await createEntry(entry('income', 20_000, { to: own, category: salary }), asGuest)
  await createEntry(entry('expense', 4_000, { from: own, category: food }), asGuest)
  await giveAccess(bank, guest, { spend: true })
  await createEntry(entry('income', 600, { to: bank, category: salary }), asGuest)
  await giveAccess(bank, guest, {})

  const { household: other } = await createOtherHousehold()
  await enter(owner, other)
  await enter(guest, other)

  return {
    ...{ owner, guest, asOwner, asGuest, bank, purse, own, food, salary, bonus, income },
    other: {
      household: other,
      asOwner: memberFor(owner),
      asGuest: memberFor(guest),
      food: await createCategory({ householdId: other.id }),
    },
  }
}

const failing = async (read: () => Promise<unknown>) =>
  read().then(
    () => 'nothing',
    (error: Error) => error.message
  )

/** The loan entries in their list, as it shows them */
const loansListed = async (member: Member) =>
  loadDetails(member, await entriesQuery(member).where('type', 'loan'))

test.group('Visible entries and loans', (group) => {
  // These make many entries, and each is written like the app does
  group.each.timeout(20_000)
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('are the same in a list and one by one, whatever the rights', async ({ assert }) => {
    const { asOwner, asGuest, bank, purse, own, other } = await home()
    await giveAccess(own, asOwner, { spend: true })
    const lent = await createLoan(lending(bank), asOwner)
    await addRepayment(lent.loan.id, repaying(purse, 100), asOwner)
    // Lent from a private account, and paid back to one of the guest
    const mixed = await createLoan(lending(purse), asOwner)
    await addRepayment(mixed.loan.id, repaying(own, 100), asOwner)
    const old = await createLoan(lending(null), asOwner)
    await addRepayment(old.loan.id, repaying(own, 100), asOwner)
    await createLoan(lending(own), asGuest)
    await createLoan(lending(null), asGuest)
    await createLoan(lending(bank), other.asOwner)
    await createEntry(entry('expense', 1, { from: bank, category: other.food }), other.asOwner)

    const compare = async (member: Member) => {
      const entries: { id: number }[] = await onlyVisibleEntries(
        db.from('transactions'),
        member
      ).select('id')
      const loans = await onlyVisibleLoans(Loan.query(), member)
      const [seenEntries, seenLoans] = [entries, loans].map((rows) => rows.map(({ id }) => id))
      const { householdId } = member
      const every = { householdId }
      const wanted: number[][] = [[], []]
      for (const row of await Transaction.query().where(every)) {
        if (await canSeeEntry(member, row)) wanted[0].push(row.id)
        const found = await failing(() => findEntryOrFail(member, row.id))
        assert.equal(found === 'nothing', wanted[0].includes(row.id))
      }
      for (const row of await Loan.query().where(every)) {
        if (await canSeeLoan(member, row)) wanted[1].push(row.id)
        assert.equal((await findLoan(member, row.id)) !== null, wanted[1].includes(row.id))
      }
      assert.sameMembers(seenEntries, wanted[0])
      assert.sameMembers(seenLoans, wanted[1])
      return [seenEntries.length, seenLoans.length]
    }

    // Of the 8 entries in March and February and the 6 of loans, the owner misses an
    // income and a loan of the guest. The guest misses 2 incomes, the transfer, the first
    // loan and the opening entry of the second. Loans from before the app: only one's own
    assert.deepEqual(await compare(asOwner), [12, 3])
    assert.deepEqual(await compare(asGuest), [8, 3])
    for (const [rights, counts] of [
      [{ spend: true, manage: true }, [8, 3]],
      // All on the bank: the incomes, the transfer and one opening entry
      [{ view: true }, [12, 4]],
    ] as const) {
      await giveAccess(bank, asGuest, rights)
      assert.deepEqual(await compare(asGuest), [...counts])
    }
    // A right in one household says nothing about the other
    assert.deepEqual(await compare(other.asGuest), [1, 0])
    await giveAccess(bank, asGuest, NOTHING)
    await giveAccess(bank, other.asGuest, { view: true })
    assert.deepEqual(await compare(asGuest), [8, 3])
    assert.deepEqual(await compare(other.asGuest), [2, 1])
  })

  test('of shared loans are the same in every way to ask, for everyone', async ({ assert }) => {
    const { owner, guest, asOwner, asGuest, bank, purse, own, other } = await home()
    const { householdId } = asOwner
    const [third, former] = [await createPerson(), await createPerson()]
    const thirdAccount = await createAccount({ userId: third.id })
    const formerAccount = await createAccount({ userId: former.id })
    for (const account of [own, thirdAccount, formerAccount]) {
      await giveAccess(account, asOwner, { spend: true })
    }
    const [asThird, asFormer] = [memberFor(third), memberFor(former)]
    const names = new Map<number, string>()
    type Shared = { everyone?: boolean; to?: Member[]; manage?: boolean }
    const add = async (
      name: string,
      account: Account | null,
      member: Member,
      { everyone = false, to = [], manage = false }: Shared = {}
    ) => {
      const { loan } = await createLoan(lending(account), member)
      const people = to.map(({ id: userId }) => ({ userId, shared: true, manage }))
      await setSharing(loan.id, { everyone, people }, member)
      names.set(loan.id, name)
      return loan
    }

    // Those from before the app are the same but for the view of an account
    for (const [kind, account] of [
      ['', purse],
      ['old ', null],
    ] as const) {
      await add(`${kind}private`, account, asOwner)
      await add(`${kind}to guest`, account, asOwner, { to: [asGuest] })
      await add(`${kind}managed by guest`, account, asOwner, { to: [asGuest], manage: true })
      await add(`${kind}to everyone`, account, asOwner, { everyone: true })
      await add(`${kind}everyone, third manages`, account, asOwner, {
        ...{ everyone: true, to: [asThird], manage: true },
      })
      await add(`${kind}to former`, account, asOwner, { to: [asFormer] })
    }
    const recorded = await add('old, repaid by guest', null, asOwner, { to: [asGuest] })
    await addRepayment(recorded.id, repaying(own, 1), asGuest)
    const byFormer = await add('old, repaid by former', null, asOwner, { to: [asFormer] })
    await addRepayment(byFormer.id, repaying(formerAccount, 1), asFormer)
    for (const { id } of [recorded, byFormer]) {
      await setSharing(id, { everyone: false, people: [] }, asOwner)
    }
    // On an account of the guest, but not by them
    const forGuest = await add('old, repaid for guest', null, asOwner)
    await addRepayment(forGuest.id, repaying(own, 1), asOwner)
    // By the guest, but on an account of somebody else
    const onThird = await add('old, repaid on third', null, asOwner, { to: [asGuest] })
    await giveAccess(thirdAccount, asGuest, { spend: true })
    await addRepayment(onThird.id, repaying(thirdAccount, 1), asGuest)
    await setSharing(onThird.id, { everyone: false, people: [] }, asOwner)
    await add('by former', formerAccount, asFormer, { everyone: true })
    await add('by former to guest', null, asFormer, { to: [asGuest] })
    // In the other household, where the third person is not
    await add('other to everyone', bank, other.asOwner, { everyone: true })
    await add('other to guest', null, other.asOwner, { to: [other.asGuest] })

    const loans = await Loan.query().orderBy('id')
    const people = [owner, guest, third, former, { id: other.household.ownerId }]
    const compare = async () => {
      for (const { id: household } of [{ id: householdId }, other.household]) {
        const seen = new Map<number, number[]>()
        for (const { id } of people) {
          const member = { id, householdId: household }
          const listed = await onlyVisibleLoans(Loan.query(), member).orderBy('id')
          const one = []
          for (const loan of loans) if (await canSeeLoan(member, loan)) one.push(loan.id)
          assert.deepEqual(
            listed.map((loan) => loan.id),
            one
          )
          seen.set(id, one)

          // With the person as a column, in every household at once
          const rows: { id: number }[] = await db
            .from('loans as wanted')
            .join('users as reader', (join) => join.onVal('reader.id', id))
            .where('wanted.household_id', household)
            .whereExists(loansVisibleTo('reader.id').whereColumn('loans.id', 'wanted.id'))
            .orderBy('wanted.id')
            .select('wanted.id')
          assert.deepEqual(
            rows.map((row) => row.id),
            one
          )
        }

        const members = await db
          .from('household_members')
          .where('household_id', household)
          .whereNull('left_at')
          .orderBy('user_id')
        for (const loan of loans.filter((one) => one.householdId === household)) {
          const viewers = await viewersOfLoan(loan, db.connection())
          assert.deepEqual(
            viewers,
            members
              .map((row) => row.user_id)
              .filter((id: number) => seen.get(id)?.includes(loan.id)),
            names.get(loan.id)
          )
        }
      }
    }
    const read = async (member: Member) => {
      const rows = await onlyVisibleLoans(Loan.query(), member).orderBy('id')
      return rows.map(({ id }) => names.get(id))
    }

    await compare()
    const both = (...kinds: string[]) => ['', 'old '].flatMap((old) => kinds.map((it) => old + it))
    const [toEveryone, managed] = ['to everyone', 'everyone, third manages']
    const forThird = both(toEveryone, managed)
    const forTheGuest = [
      ...both('to guest', 'managed by guest', toEveryone, managed),
      ...['old, repaid by guest', 'by former', 'by former to guest'],
    ]
    assert.deepEqual(await read(asGuest), forTheGuest)
    assert.deepEqual(await read(asThird), [...forThird, 'by former'])
    assert.deepEqual(await read(asFormer), [
      ...both(toEveryone, managed, 'to former'),
      ...['old, repaid by former', 'by former', 'by former to guest'],
    ])
    assert.deepEqual(await read(other.asGuest), ['other to everyone', 'other to guest'])

    // They keep only what they added or recorded, for when they return
    await leave(asFormer)
    await compare()
    assert.deepEqual(await read(asFormer), [
      ...['old, repaid by former', 'by former', 'by former to guest'],
    ])
    // Those they shared stay shared
    assert.deepEqual(await read(asGuest), forTheGuest)
    assert.deepEqual(await read(asThird), [...forThird, 'by former'])

    // The rest shows with the account, but not one from before the app
    await giveAccess(purse, asThird, { view: true })
    await compare()
    assert.deepEqual(await read(asThird), [
      ...['private', 'to guest', 'managed by guest', toEveryone, managed, 'to former'],
      ...[`old ${toEveryone}`, `old ${managed}`, 'by former'],
    ])

    // Whoever joins later sees those for everyone
    const late = await createPerson()
    people.push(late)
    await compare()
    assert.deepEqual(await read(memberFor(late)), [...forThird, 'by former'])
  })

  test('a loan someone sees comes with all its entries and only such loans are totalled', async ({
    assert,
  }) => {
    const { asOwner, asGuest, bank, purse, own } = await home()
    await giveAccess(own, asOwner, { spend: true })
    const { loan } = await createLoan(lending(purse, 5_000), asOwner)
    await addRepayment(loan.id, repaying(bank, 1_000), asOwner)
    await createLoan(lending(bank, 800), asOwner)
    await createLoan(lending(null, 70), asOwner)

    assert.deepEqual(await listLoans(asGuest), [])
    assert.deepEqual(await loanTotals(asGuest), { owedToUs: 0, owedByUs: 0 })
    assert.deepEqual(await loanTotals(asOwner), { owedToUs: 4_870, owedByUs: 0 })

    // One repayment on an account of the guest shows them that loan
    await addRepayment(loan.id, repaying(own, 500), asOwner)
    const [only, ...others] = await listLoans(asGuest)
    assert.lengthOf(others, 0)
    assert.include(only, { repaid: 1_500, outstanding: 3_500 })
    assert.deepEqual(await loanTotals(asGuest), { owedToUs: 3_500, owedByUs: 0 })
    const found = (await findLoan(asGuest, loan.id))!
    assert.sameMembers(
      found.entries.map(({ amount }) => amount),
      [5_000, 1_000, 500]
    )
    // The list of entries still has only the one on their own account
    const listed = await loansListed(asGuest)
    assert.deepEqual(
      listed.map((row) => [row.amount, row.loan?.id]),
      [[500, loan.id]]
    )
  })

  test('an entry without a loan to show has none loaded', async ({ assert }) => {
    const { asOwner, asGuest, own } = await home()
    await giveAccess(own, asOwner, { spend: true })
    const { loan } = await createLoan(lending(null), asOwner)
    await addRepayment(loan.id, repaying(own, 500), asOwner)

    const [seen] = await loansListed(asGuest)
    assert.isNull(seen.loan ?? null)
    const [theirs] = await loansListed(asOwner)
    assert.equal(theirs.loan.id, loan.id)
  })
})

test.group('Reports with private accounts', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('count all spending, the income one sees, and net on viewable accounts', async ({
    assert,
  }) => {
    const { asOwner, asGuest, bank, purse, salary, food } = await home()
    await setMonthLimit(asOwner, food.id, MONTH, 10_000)
    const before = '2026-02'

    // Net is 20,000 - 4,000 on their own account, without the 600 on the bank
    const march = { month: MONTH, income: 20_600, expense: 11_000, net: 16_000 }
    const february = { month: before, income: 0, expense: 2_000, net: 0 }
    assert.deepEqual(await monthTotals(asGuest, MONTH), march)
    assert.deepEqual(await monthSeries(asGuest, MONTH, 2), [february, march])
    assert.deepEqual(compareTotals(march, february).net, {
      current: 16_000,
      previous: 0,
      change: 16_000,
    })

    const { month: shown, ...marchTotals } = march
    const beside = await seriesAndTotals(asGuest, { month: MONTH, count: 1 }, [monthRange(shown)])
    assert.deepEqual(beside.totals, [marchTotals])

    // The owner misses the account of the guest: 50,600 - 7,000
    const forOwner = { month: MONTH, income: 50_600, expense: 11_000, net: 43_600 }
    assert.deepEqual(await monthTotals(asOwner, MONTH), forOwner)

    const earned = async (member: Member) => {
      const { total, categories } = await categoryTotals(member, MONTH, 'income')
      return [total, categories.map((row) => [row.categoryId, row.total, row.direct])]
    }
    assert.deepEqual(await earned(asGuest), [20_600, [[salary.id, 20_600, 20_600]]])
    assert.deepEqual(await earned(asOwner), [50_600, [[salary.id, 50_600, 600]]])
    const comparison = await compareMonths(asGuest, MONTH, 'income')
    assert.include(comparison, { current: 20_600, previous: 0 })
    assert.deepEqual(comparison.categories[0].subcategories, [])

    // Each figure is that of the list it links to
    for (const member of [asGuest, asOwner]) {
      for (const [category, kind] of [
        [salary, 'income'],
        [food, 'expense'],
      ] as const) {
        const filters = { ...all, month: MONTH, categoryId: category.id }
        const { totals } = await listEntries(member, filters)
        const { total } = await categoryTotals(member, MONTH, kind)
        assert.equal(totals[kind], total)
      }
    }

    // Spending and limits are the same for everyone
    for (const member of [asGuest, asOwner]) {
      const { total } = await categoryTotals(member, MONTH, 'expense')
      assert.equal(total, 11_000)
      const budget = await budgetOverview(member, MONTH)
      assert.include(budget.totals, { limit: 10_000, spent: 11_000, expense: 11_000 })
    }
    // Personal: 20,000 - 4,000, and 50,600 - 7,000
    for (const [member, net] of [
      [asGuest, 16_000],
      [asOwner, 43_600],
    ] as const) {
      const { savings } = await budgetOverview(member, MONTH)
      assert.equal(savings.net, net)
    }

    assert.isTrue(await hasHiddenAccounts(asGuest))
    await giveAccess(bank, asGuest, { spend: true, manage: true })
    assert.deepEqual(await monthTotals(asGuest, MONTH), march)
    await giveAccess(bank, asGuest, { view: true })
    // 70,600 - 11,000, as the purse has neither
    const whole = { month: MONTH, income: 70_600, expense: 11_000, net: 59_600 }
    assert.deepEqual(await monthTotals(asGuest, MONTH), whole)
    assert.deepEqual(await earned(asGuest), [70_600, [[salary.id, 70_600, 20_600]]])
    assert.isTrue(await hasHiddenAccounts(asGuest))
    await giveAccess(purse, asGuest, { view: true })
    assert.isFalse(await hasHiddenAccounts(asGuest))
  })

  test('account totals cover viewable accounts, and Safe to spend stays the same', async ({
    assert,
  }) => {
    const { asOwner, asGuest, bank, owner } = await home()
    const card = await createAccount({
      ...cardFields,
      name: 'Card',
      userId: owner.id,
      openingBalance: -5_000,
    })
    const before = await safeToSpend(asGuest, { now: NOW })
    const read = async (member: Member) => {
      const { accounts, totals, hiddenAccounts } = await accountOverview(member)
      return {
        hiddenAccounts,
        totals,
        balances: accounts.map((row) => [row.account.name, row.balance, row.card?.owed ?? null]),
        used: accounts.map(({ hasEntries }) => hasEntries),
      }
    }

    // 9,000 + 20,000 - 4,000
    assert.deepEqual(await read(asGuest), {
      // Those that are private are not even counted
      hiddenAccounts: 0,
      totals: { money: 25_000, cardsOwed: 0 },
      balances: [['Own', 25_000, null]],
      used: [true],
    })
    await giveAccess(card, asGuest, { view: true })
    await giveAccess(bank, asGuest, { spend: true, manage: true })
    const seen = await read(asGuest)
    assert.deepEqual(seen.totals, { money: 25_000, cardsOwed: 5_000 })
    assert.equal(seen.hiddenAccounts, 1)
    assert.deepEqual(seen.used, [null, null, true])
    assert.deepEqual(await safeToSpend(asGuest, { now: NOW }), before)
    // 100,000 + 80,600 - 9,000 - 3,000 in the bank, and 3,000 in the purse
    const forOwner = await read(asOwner)
    assert.deepEqual(forOwner.totals, { money: 171_600, cardsOwed: 5_000 })
  })

  test('the accounts of the dashboard say the same as the accounts page', async ({ assert }) => {
    const { asOwner, asGuest, bank, owner } = await home()
    const fields = { ...cardFields, userId: owner.id, openingBalance: -5_000 }
    const card = await createAccount({ ...fields, name: 'Card' })
    await createAccount({ ...fields, name: 'Old card', archivedAt: DateTime.now() })
    const compare = async (member: Member) => {
      const shown = await accountSummaries(member)
      const { accounts } = await accountOverview(member)
      assert.deepEqual(
        shown,
        accounts
          .filter(({ account }) => !account.archivedAt)
          .map(({ account: { id, name, type, userId, user }, balance, card: status }) => ({
            ...{ id, name, type, userId, owner: user.displayName },
            ...{ balance, card: status },
          }))
      )
      return shown.map((row) => [row.name, row.balance, row.card?.owed ?? null])
    }

    assert.deepEqual(await compare(asGuest), [['Own', 25_000, null]])
    // To use and change an account is not to see what is in it
    await giveAccess(bank, asGuest, { spend: true, manage: true })
    await giveAccess(card, asGuest, { view: true })
    assert.deepEqual(await compare(asGuest), [
      ['Bank', null, null],
      ['Card', -5_000, 5_000],
      ['Own', 25_000, null],
    ])
    await compare(asOwner)

    // Not even names, for a page that was asked for as they left
    await leave(asGuest)
    assert.deepEqual(await accountSummaries(asGuest), [])
  })

  test('a category says that it is used only for entries one can see', async ({ assert }) => {
    const { asOwner, asGuest, bonus, food } = await home()
    const used = async (member: Member) => {
      const rows = await categoryOverview(member)
      return [bonus, food].map(({ id }) => rows.find((row) => row.category.id === id)!.hasEntries)
    }

    assert.deepEqual(await used(asOwner), [true, true])
    assert.deepEqual(await used(asGuest), [false, true])
    assert.match(await failing(() => deleteCategory(asGuest, bonus.id)), /only be archived/)
  })
})

test.group('The list of entries with private accounts', (group) => {
  // These make many entries, and each is written like the app does
  group.each.timeout(20_000)
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('counts, totals and sorts only what one can see', async ({ assert }) => {
    const { asOwner, asGuest, bank, purse } = await home()
    const read = async (member: Member, filters = {}) => {
      const list = await listEntries(member, { ...all, ...filters })
      return [
        list.entries.map(({ amount }) => amount),
        list.pagination.total,
        list.totals,
        list.hasAnyEntry,
      ]
    }

    // The newest first
    assert.deepEqual(await read(asGuest), [
      [600, 4_000, 20_000, 7_000, 2_000],
      5,
      { income: 20_600, expense: 13_000 },
      true,
    ])
    // A private account is none to filter by, although its expenses are in the list
    const none = [[], 0, { income: 0, expense: 0 }, true]
    assert.deepEqual(await read(asGuest, { accountId: bank.id }), none)
    await giveAccess(bank, asGuest, { spend: true })
    assert.deepEqual(await read(asGuest, { accountId: bank.id }), [
      [600, 7_000, 2_000],
      3,
      { income: 600, expense: 9_000 },
      true,
    ])
    assert.deepEqual(await read(asGuest, { accountId: purse.id }), none)
    const recent = await recentEntries(asGuest, 3)
    assert.deepEqual(
      recent.map(({ amount }) => amount),
      [600, 4_000, 20_000]
    )
    // The transfer is on their purse too, and the income of the guest is not theirs
    assert.deepEqual(await read(asOwner), [
      [600, 4_000, 3_000, 7_000, 50_000, 2_000, 30_000],
      7,
      { income: 80_600, expense: 13_000 },
      true,
    ])
  })

  test('has no entry when all of them are hidden', async ({ assert }) => {
    const { asOwner, asGuest } = await home()
    await db.from('transactions').whereIn('type', ['expense', 'income']).delete()

    assert.include(await listEntries(asGuest, all), { hasAnyEntry: false })
    assert.include(await listEntries(asOwner, all), { hasAnyEntry: true })
  })

  test('shows what other households did with a viewable account, and nothing more', async ({
    assert,
  }) => {
    const { owner, guest, asOwner, asGuest, bank, own, other } = await home()
    const inOther = { ...other.asOwner }
    await createEntry(entry('expense', 111, { from: bank, category: other.food }), inOther)
    const { household: third } = await createOtherHousehold('Third')
    await enter(owner, third)
    await createLoan({ ...lending(bank, 222), note: 'Hush', date: '2026-02-20' }, memberFor(owner))
    await giveAccess(own, inOther, { spend: true })
    await createEntry(entry('transfer', 333, { from: own, to: bank }), inOther)
    const read = async (member: Member, filters = {}) => {
      const list = await listEntries(member, { ...all, accountId: bank.id, ...filters })
      return list.otherEntries
    }
    const rows = [
      { date: DAY, amount: 333, household: 'Other', direction: 'in' },
      { date: DAY, amount: 111, household: 'Other', direction: 'out' },
      { date: '2026-02-20', amount: 222, household: 'Third', direction: 'out' },
    ]

    assert.deepEqual(await read(asOwner), rows)
    // Without the right here, also with one there or any other
    await giveAccess(bank, other.asGuest, { view: true })
    await giveAccess(bank, asGuest, { spend: true, manage: true })
    assert.deepEqual(await read(asGuest), [])
    const without = await listEntries(asGuest, { ...all, accountId: bank.id })
    assert.equal(without.pagination.total, 3)

    await giveAccess(bank, asGuest, { view: true })
    // They are in "Other", but not in "Third"
    assert.deepEqual(await read(asGuest), [rows[0], rows[1], { ...rows[2], household: null }])
    assert.deepEqual(await read(asGuest, { month: '2026-02' }), [{ ...rows[2], household: null }])
    assert.deepEqual(await read(asGuest, { month: '2026-01' }), [])
    for (const filters of [
      { type: 'expense' },
      { type: 'transfer' },
      { categoryId: other.food.id },
      { personId: owner.id },
      { personId: guest.id },
      { search: 'Hush' },
      { accountId: null },
    ]) {
      assert.deepEqual(await read(asGuest, filters), [], JSON.stringify(filters))
    }

    // In the count, but not in the totals
    const list = await listEntries(asGuest, { ...all, accountId: bank.id })
    assert.equal(list.pagination.total, list.entries.length + 3)
    assert.deepEqual(list.totals, { income: 80_600, expense: 9_000 })
  })

  test('pages have each row once, in the order of the days', async ({ assert }) => {
    const { asOwner, bank, food, other } = await home()
    // Two of each on every day: 40 more here, and 40 there
    for (let day = 1; day <= 20; day++) {
      const date = `2026-04-${String(day).padStart(2, '0')}`
      for (const amount of [day * 10, day * 10 + 1]) {
        await createEntry(entry('expense', amount, { from: bank, category: food }, date), asOwner)
        await createEntry(
          entry('expense', amount, { from: bank, category: other.food }, date),
          other.asOwner
        )
      }
    }

    const filters = { ...all, accountId: bank.id, month: '2026-04' }
    const seen: string[] = []
    for (const page of [1, 2, 3]) {
      const list = await listEntries(asOwner, { ...filters, page })
      assert.deepEqual(list.pagination, { page, lastPage: 3, total: 80 })
      const rows = [
        ...list.entries.map(({ date, amount }) => `${date} own ${amount}`),
        ...list.otherEntries.map(({ date, amount }) => `${date} them ${amount}`),
      ]
      assert.lengthOf(rows, page === 3 ? 20 : PER_PAGE)
      seen.push(
        ...rows.sort((a, b) => b.slice(0, 10).localeCompare(a.slice(0, 10)) || order(a) - order(b))
      )
    }
    const wanted = Array.from({ length: 20 }, (_, index) => 20 - index).flatMap((day) => {
      const date = `2026-04-${String(day).padStart(2, '0')}`
      return ['own', 'them'].flatMap((who) =>
        [day * 10 + 1, day * 10].map((amount) => `${date} ${who} ${amount}`)
      )
    })
    assert.deepEqual(seen, wanted)

    // Any first and last day limits theirs as well, in the count and on the pages
    const period = { start: '2026-04-03', end: '2026-04-05' }
    const some = await listEntries(asOwner, { ...filters, month: null, period })
    assert.equal(some.pagination.total, 12)
    for (const rows of [some.entries, some.otherEntries]) {
      assert.deepEqual(
        [...new Set(rows.map(({ date }) => date))],
        ['2026-04-05', '2026-04-04', '2026-04-03']
      )
    }

    // Past the end is the last page, and one with only theirs works too
    const last = await listEntries(asOwner, { ...filters, page: 9 })
    assert.equal(last.pagination.page, 3)

    function order(row: string) {
      return row.includes('own') ? 0 : 1
    }
  })
})

test.group('Files of hidden entries', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('are passed over like missing ones when removed from another entry', async ({ assert }) => {
    const { owner, asOwner, asGuest, bank, own, food, income } = await home()
    const spent = await createEntry(entry('expense', 5, { from: bank, category: food }), asOwner)
    const mine = await createEntry(entry('expense', 6, { from: own, category: food }), asGuest)
    const fileOf = ({ id }: { id: number }) =>
      Attachment.create({
        ...{ transactionId: id, originalName: 'a.pdf', mimeType: 'application/pdf', size: 1 },
        ...{ storagePath: `hidden-${id}`, uploadedBy: owner.id },
      })
    const [hidden, visible] = [await fileOf(income), await fileOf(spent)]
    const remove = (id: number) =>
      failing(() =>
        saveWithAttachments(
          (client) =>
            updateEntry(mine.id, entry('expense', 6, { from: own, category: food }), asGuest, {
              client,
            }),
          { add: [], removeIds: [id] },
          asGuest
        )
      )

    assert.equal(await remove(hidden.id + 1_000), 'nothing')
    assert.equal(await remove(hidden.id), 'nothing')
    assert.match(await remove(visible.id), /not attached to this entry/)
    assert.lengthOf(await Attachment.all(), 2)
  })
})

test.group('Bills of private cards', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  /** 5,000 owed by the 5th, due on the 20th, which is in 5 days from "NOW" */
  const visa = (owner: User) =>
    createAccount({
      ...{ ...cardFields, name: 'Visa', userId: owner.id, openingBalance: -5_000 },
      ...{ statementDay: 5, dueDay: 15 },
      createdAt: DateTime.fromISO('2026-01-01T00:00:00Z'),
    })

  test('are shown to those who see the balance of the card', async ({ assert }) => {
    const { owner, asOwner, asGuest, other } = await home()
    const card = await visa(owner)
    const period = { from: '2026-03-15', to: '2026-03-15' }
    const bills = async (member: Member) => {
      const due = await cardBills(member, period)
      const coming = await upcoming(member, { days: 7, now: NOW })
      return [due.length, coming.length]
    }

    assert.deepEqual(await bills(asOwner), [1, 1])
    await giveAccess(card, asGuest, { spend: true, manage: true })
    await giveAccess(card, other.asGuest, { view: true })
    assert.deepEqual(await bills(asGuest), [0, 0])
    assert.deepEqual(await bills(other.asGuest), [1, 1])
    await giveAccess(card, asGuest, { view: true })
    assert.deepEqual(await bills(asGuest), [1, 1])
  })

  test('are reminded of once, in whichever household one sees the card', async ({ assert }) => {
    const { owner, guest, asGuest, other } = await home()
    const card = await visa(owner)
    const third = await createPerson()
    await giveAccess(card, third, { spend: true, manage: true })
    const recipients = async () => {
      await db.from('notifications').delete()
      await db.from('reminder_days').delete()
      await runReminders(NOW)
      const rows = await NotificationRecipient.query().orderBy('userId')
      return rows.map(({ userId }) => userId)
    }

    assert.deepEqual(await recipients(), [owner.id])
    await giveAccess(card, other.asGuest, { view: true })
    assert.deepEqual(await recipients(), [owner.id, guest.id])
    // In both, still one
    await giveAccess(card, asGuest, { view: true })
    assert.deepEqual(await recipients(), [owner.id, guest.id])
    await giveAccess(card, other.asGuest, {})
    assert.deepEqual(await recipients(), [owner.id, guest.id])
    await giveAccess(card, asGuest, {})
    assert.deepEqual(await recipients(), [owner.id])
  })

  test('are gone from the notifications once the card is private again', async ({
    assert,
    cleanup,
  }) => {
    const { owner, guest, asGuest } = await home()
    const push = await fakePushService(cleanup)
    const card = await visa(owner)
    await giveAccess(card, asGuest, { view: true })
    const device = push.device()
    device.answer(500)
    await device.saveFor(guest)
    // Real time, or what is to be sent would be too old
    const day = DateTime.now().setZone('Asia/Dhaka')
    await card.merge({ dueDay: day.day, statementDay: 1 }).save()
    await runReminders(new Date(`${day.toISODate()}T03:00:00Z`))
    await pushesSettled()

    const read = async (user: User) => {
      const { items, pagination } = await listNotifications(user)
      return [items.length, pagination.total, await unreadCount(user)]
    }
    assert.deepEqual(await read(guest), [1, 1, 1])
    assert.deepEqual(await read(owner), [1, 1, 1])
    // It failed, and is to be tried again
    assert.lengthOf(device.requests(), 1)
    assert.lengthOf(await PushDelivery.all(), 1)

    await giveAccess(card, asGuest, { spend: true })
    assert.deepEqual(await read(guest), [0, 0, 0])
    assert.deepEqual(await read(owner), [1, 1, 1])
    await PushDelivery.query().update({ nextAttemptAt: DateTime.now().minus({ minutes: 1 }) })
    await startPushes()
    await pushesSettled()
    assert.lengthOf(device.requests(), 1)
    assert.lengthOf(await PushDelivery.all(), 0)
  })
})
