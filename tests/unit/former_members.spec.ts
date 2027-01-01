import Account from '#models/account'
import AccountPermission from '#models/account_permission'
import Attachment from '#models/attachment'
import HouseholdMember from '#models/household_member'
import Loan from '#models/loan'
import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import PushDelivery from '#models/push_delivery'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import User from '#models/user'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  accessTo,
  changeableEntries,
  givenAccess,
  hasHiddenAccounts,
  viewersOf,
} from '#services/access/account_access_service'
import { setAccess } from '#services/access/account_sharing_service'
import { accountOverview, findAccountOrFail, ownTotals } from '#services/accounts/account_service'
import { deliverAlerts, saveAlert } from '#services/alerts/alert_delivery_service'
import { saveWithAttachments } from '#services/attachments/attachment_service'
import { findBalance } from '#services/accounts/balance_service'
import {
  budgetOverview,
  limitStatuses,
  setDefaultLimit,
  setSavingsTarget,
} from '#services/planning/budget_service'
import { currentMonth, monthRange, today } from '#utils/dates'
import { findMemberIds, isFormer } from '#services/members/household_member_service'
import {
  findMember,
  householdsOf,
  joinHousehold,
  switchHousehold,
} from '#services/households/household_service'
import type { Member } from '#services/members/member'
import { invite } from '#services/households/invitation_service'
import { laterWorkSettled } from '#services/system/after_answer_service'
import { endMembership } from '#services/households/leaving_service'
import { countCash, createEntry, deleteEntry, updateEntry } from '#services/ledger/ledger_service'
import {
  addRepayment,
  deleteLoan,
  deleteRepayment,
  updateLoan,
  updateRepayment,
} from '#services/loans/loan_service'
import { findLoan, listLoans, loanActions } from '#services/loans/loan_query_service'
import {
  alertMessages,
  listNotifications,
  unreadCount,
} from '#services/alerts/notification_service'
import { pushesSettled, startPushes } from '#services/alerts/push_delivery_service'
import {
  categoryTotals,
  contributions,
  monthSeries,
  personalMonthTotals,
} from '#services/ledger/report_service'
import { safeToSpend } from '#services/planning/safe_to_spend_service'
import {
  createScheduledItem,
  listScheduledItems,
  markPaid,
  ownUnpaidOccurrences,
  updateScheduledItem,
} from '#services/planning/scheduled_item_service'
import { entryFormOptions, filterOptions } from '#services/ledger/entry_options_service'
import { listEntries, type EntryFilters } from '#services/ledger/entry_query_service'
import { loadDetails } from '#services/ledger/entry_details_service'
import TransactionTransformer from '#transformers/transaction_transformer'
import {
  ALL,
  costing,
  earn,
  family,
  LAST_MONTH,
  lending,
  move,
  repaying,
  spend,
  type Family,
} from '#tests/helpers/former_member'
import {
  createOtherHousehold,
  createPerson,
  enter,
  leave,
  memberFor,
} from '#tests/helpers/households'
import { createAccount, createCategory, giveAccess, insertEntry } from '#tests/helpers/ledger'
import { fakePushService } from '#tests/helpers/push'

const NO_FILTERS: EntryFilters = {
  ...{ month: null, period: null, type: null, accountId: null, categoryId: null, personId: null },
  ...{ forWhom: null, search: null, page: 1 },
}
const MISSING = 2_000_000_000
const HAS_FORMER =
  'This entry cannot be changed or deleted, because it is on an account of someone who has left the household'
const LOAN_HAS_FORMER = /^This loan cannot be changed or deleted, because an entry of it is on/

async function refusal(write: () => Promise<unknown>) {
  try {
    await write()
  } catch (error) {
    return error as Error & { field?: string; constraint?: string; code?: string; column?: string }
  }
  throw new Error('Expected a refusal')
}

/** As PostgreSQL says it. The savepoint keeps the test's transaction going. */
async function refusedByDatabase(write: () => Promise<unknown>) {
  const savepoint = await db.transaction()
  return refusal(write).finally(() => savepoint.rollback())
}

const namesOf = (accounts: { name: string }[]) => accounts.map(({ name }) => name).sort()

test.group('Someone leaves a household', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  let home: Family

  group.each.setup(async () => {
    home = await family()
  })

  /** Every figure that must be the same before and after. Income is in another test */
  async function figures({ asAnn, asBen, asCat, food, annBank, benBank, benCash }: Family) {
    const month = currentMonth()
    const balances = []
    for (const { id } of [annBank, benBank, benCash]) {
      const found = await findBalance(id)
      balances.push(found!.balance)
    }
    const whoPaid = []
    for (const each of [month, LAST_MONTH]) {
      const { members, totals } = await contributions(asCat, each)
      whoPaid.push(
        totals,
        members.map(({ person: { id, name }, ...sums }) => ({ id, name, ...sums }))
      )
    }
    const spent = async (member: Member) => {
      const series = await monthSeries(member, month, 2)
      return series.map(({ expense }) => expense)
    }
    const { categories } = await budgetOverview(asAnn, month)

    return {
      balances,
      whoPaid,
      spending: [await spent(asAnn), await spent(asCat)],
      byCategory: [
        await categoryTotals(asAnn, month, 'expense'),
        await categoryTotals(asAnn, LAST_MONTH, 'expense'),
      ],
      limits: [await limitStatuses(asAnn, food.id, month), categories],
      // All of the reports of someone who had no rights on Ben's accounts
      reports: await monthSeries(asCat, month, 2),
      list: await listOf(asCat, {}),
      // Their own figures, wherever they are looked at
      own: [
        await personalMonthTotals(asBen, month),
        await personalMonthTotals(asBen, LAST_MONTH),
        await ownTotals(asBen),
        await personalMonthTotals(asAnn, month),
        await ownTotals(asAnn),
      ],
    }
  }

  async function listOf(member: Member, filters: Partial<EntryFilters>) {
    const { entries, totals, pagination, otherEntries, hasAnyEntry } = await listEntries(member, {
      ...NO_FILTERS,
      ...filters,
    })
    return { ids: entries.map(({ id }) => id), totals, pagination, otherEntries, hasAnyEntry }
  }

  /** An entry as a screen gets it */
  async function shown(member: Member, id: number) {
    const entries = await loadDetails(member, [await Transaction.findOrFail(id)])
    return new TransactionTransformer(entries[0], changeableEntries(entries)).toObject()
  }

  test('no balance changes, and no spending of the past', async ({ assert }) => {
    await setDefaultLimit(home.asAnn, home.food.id, 10_000)
    const before = await figures(home)
    // By hand: 50000 - 300 - 110 + 900 + 40 - 30 + 60 - 1000 lent
    assert.deepEqual(before.balances, [90_000 - 200 - 40 + 30 - 1_000 + 70, 49_560, 0])

    await leave(home.ben)

    assert.deepEqual(await figures(home), before)
  })

  test('their income, transfers and loans go from what others see of the past', async ({
    assert,
  }) => {
    const { asAnn, asCat, benBank, benCash, salary, ...rest } = home
    const hidden = await createEntry(move(benBank, benCash, 7), home.asBen)
    const byAnn = await createEntry(earn(benBank, salary, 50), asAnn)
    const month = currentMonth()
    const seen = async (member: Member) => {
      const [{ income, expense, net }] = await monthSeries(member, month, 1)
      const { total } = await categoryTotals(member, month, 'income')
      const { ids } = await listOf(member, { month })
      return { income, expense, net, byCategory: total, ids }
    }
    const before = await seen(asAnn)
    const forCat = await seen(asCat)
    // Ann can view the accounts of Ben: 900 + 50 earned, 300 + 200 spent
    assert.deepInclude(before, { income: 950, byCategory: 950, expense: 500, net: 450 })
    const entriesOfLoan = await Transaction.query().where('loanId', rest.loanOfBen.id)
    const goes = [rest.earned, hidden, ...entriesOfLoan].map(({ id }) => id)
    assert.includeMembers(before.ids, goes)

    await leave(home.ben)

    const after = await seen(asAnn)
    // She recorded the 50 herself. Net is about accounts she can view, so only her own
    assert.deepInclude(after, { income: 50, byCategory: 50, expense: 500, net: -200 })
    assert.sameMembers(
      after.ids,
      before.ids.filter((id) => !goes.includes(id))
    )
    // What she recorded, or what has an account of hers on the other side
    const { fromBen, toBen, repaidToBen, paidByBen } = rest
    assert.includeMembers(
      after.ids,
      [byAnn, fromBen, toBen, repaidToBen, paidByBen].map(({ id }) => id)
    )
    // Whoever could not view his accounts sees what they saw
    assert.deepEqual(await seen(asCat), forCat)
  })

  test('someone who had left is in "Who paid" only where they paid or it was for them', async ({
    assert,
  }) => {
    const { ann, ben, cat, asAnn, annBank, food } = home
    // For them only, two months ago
    const long = `${LAST_MONTH.slice(0, 4)}-01-05`
    const isApart = !long.startsWith(LAST_MONTH) && !long.startsWith(currentMonth())
    if (isApart) await createEntry({ ...spend(annBank, food, 5, ben.id), date: long }, asAnn)
    await leave(ben)
    const people = async (month: string) => {
      const { members } = await contributions(asAnn, month)
      return members.map(({ person }) => [person.id, person.former])
    }
    const others = [
      [ann.id, false],
      [cat.id, false],
    ]

    assert.sameDeepMembers(await people(currentMonth()), [...others, [ben.id, true]])
    assert.sameDeepMembers(await people(LAST_MONTH), [...others, [ben.id, true]])
    if (isApart) {
      assert.sameDeepMembers(await people(long.slice(0, 7)), [...others, [ben.id, true]])
    }
    assert.sameDeepMembers(await people('2001-01'), others)
  })

  test('to everyone else their accounts do not exist', async ({ assert }) => {
    const { asAnn, benBank, benCash, annBank, food, salary, ben } = home
    await leave(ben)

    const access = await accessTo(asAnn, [annBank.id, benBank.id])
    assert.deepEqual([...access.keys()], [annBank.id])
    const { accounts, totals, hiddenAccounts } = await accountOverview(asAnn)
    assert.deepEqual(namesOf(accounts.map(({ account }) => account)), ['Ann bank'])
    assert.deepEqual([totals.money, hiddenAccounts], [88_860, 0])
    const form = await entryFormOptions(asAnn)
    assert.deepEqual(namesOf(form.accounts), ['Ann bank'])
    assert.notInclude(
      form.people.map(({ id }) => id),
      ben.id
    )
    const filters = await filterOptions(asAnn)
    assert.deepEqual(namesOf(filters.accounts), ['Ann bank'])
    assert.notInclude(
      filters.people.map(({ id }) => id),
      ben.id
    )
    for (const page of [1, 7]) {
      assert.deepEqual(
        await listOf(asAnn, { accountId: benBank.id, page }),
        await listOf(asAnn, { accountId: MISSING, page })
      )
    }

    const missing = 'This account does not exist'
    for (const write of [
      () => createEntry(spend(benBank, food), asAnn),
      () => createEntry(earn(benBank, salary), asAnn),
      () => createEntry(move(annBank, benBank), asAnn),
      () => createEntry(move(benBank, annBank), asAnn),
      () => countCash({ accountId: benCash.id, countedAmount: 5 }, asAnn),
      () => createScheduledItem(costing('New', food, benBank), asAnn),
      () => addRepayment(home.loan.id, repaying(benBank), asAnn),
      () => updateEntry(home.forBen.id, spend(benBank, food), asAnn),
    ]) {
      const error = await refusal(write)
      assert.equal(error.message, missing)
    }
    const rent = await refusal(() =>
      markPaid(home.rent.id, { ...payment(), fromAccountId: benBank.id }, asAnn)
    )
    assert.equal(rent.message, missing)
    for (const find of [
      () => findAccountOrFail(asAnn, benBank.id),
      () => setAccess(benBank.id, home.cat.id, ALL, asAnn),
    ]) {
      const error = await refusal(find)
      assert.equal(error.code, 'E_ROW_NOT_FOUND')
    }
  })

  const payment = () => ({ dueOn: today(), amount: 700, date: today() })

  test('old entries keep their names, but tell nothing new about their accounts', async ({
    assert,
  }) => {
    const { asAnn, ben, benBank, paidByBen, forBen, toBen, earned } = home
    const before = await shown(asAnn, paidByBen.id)
    assert.deepInclude(before.fromAccount, { name: 'Ben bank', owner: 'Ben', former: false })
    assert.isTrue(before.canChange)

    await leave(ben)
    await benBank.merge({ name: 'Secret plans', archivedAt: DateTime.now() }).save()

    const theirs = {
      ...{ id: benBank.id, name: 'Account', type: null },
      ...{ userId: ben.id, owner: 'Ben', archived: false, former: true },
    }
    const paid = await shown(asAnn, paidByBen.id)
    assert.deepEqual(paid.fromAccount, theirs)
    assert.isFalse(paid.canChange)
    assert.isFalse(paid.createdByFormer)
    const moved = await shown(asAnn, toBen.id)
    assert.deepEqual(moved.toAccount, theirs)
    assert.deepInclude(moved.fromAccount, { name: 'Ann bank', former: false })
    const personal = await shown(asAnn, forBen.id)
    assert.deepEqual(personal.personalFor, { id: ben.id, name: 'Ben', former: true })
    const last = await shown(asAnn, home.paidLastMonth.id)
    assert.deepInclude(last, { createdBy: 'Ben', createdByFormer: true })

    // All expenses are for everyone. The right to see the others is gone
    const { ids } = await listOf(asAnn, {})
    assert.includeMembers(ids, [paidByBen.id, home.paidLastMonth.id, forBen.id, toBen.id])
    assert.notInclude(ids, earned.id)
  })

  test('says that figures leave accounts out only for what everyone knows of', async ({
    assert,
  }) => {
    const { asAnn, asCat, ann, cat, annBank } = home
    await giveAccess(annBank, asCat, { view: true })
    assert.isFalse(await hasHiddenAccounts(asAnn))
    await leave(home.ben)
    // Net leaves out what was paid from Ben's account
    assert.isTrue(await hasHiddenAccounts(asAnn))
    assert.isTrue(await hasHiddenAccounts(asCat))

    // Someone else had only income, which must not show
    const { household } = home
    const dan = await createPerson({ household })
    const bank = await createAccount({ userId: dan.id })
    await createEntry(earn(bank, home.salary, 77), memberFor(dan))
    await db.from('transactions').where({ type: 'expense', from_owner_id: home.ben.id }).delete()
    assert.isTrue(await hasHiddenAccounts(asAnn))
    await leave(dan)
    assert.isFalse(await hasHiddenAccounts(asAnn))
    const members = await db.transaction((client) => findMemberIds(asAnn, client))
    assert.deepEqual(members, [ann.id, cat.id])
  })

  test('nobody can change an entry with an account of theirs on either side', async ({
    assert,
  }) => {
    const { asAnn, ben, annBank, food, paidByBen, toBen, fromBen, forBen } = home
    // Ann recorded it, so that she still sees it
    await Transaction.query().where('id', fromBen.id).update({ created_by: home.ann.id })
    await leave(ben)
    const entries = await loadDetails(asAnn, await Transaction.query().orderBy('id'))
    const changeable = changeableEntries(entries)
    assert.isFalse([paidByBen, toBen, fromBen].some(({ id }) => changeable.has(id)))
    assert.isTrue(changeable.has(forBen.id))
    const before = await Transaction.query().orderBy('id').pojo()

    for (const { id } of [paidByBen, toBen, fromBen]) {
      for (const write of [
        () => deleteEntry(id, asAnn),
        () => updateEntry(id, spend(annBank, food), asAnn),
        () => updateEntry(id, move(annBank, home.benBank, 41), asAnn),
        () =>
          saveWithAttachments(
            (client) => updateEntry(id, spend(annBank, food), asAnn, { client }),
            { add: [], removeIds: [1] },
            asAnn
          ),
      ]) {
        const error = await refusal(write)
        assert.deepEqual([error.name, error.message], ['LedgerException', HAS_FORMER])
      }
    }
    assert.deepEqual(await Transaction.query().orderBy('id').pojo(), before)
    // One that they cannot see is still only missing
    const hidden = await refusal(() => deleteEntry(paidByBen.id + MISSING / 2, asAnn))
    const income = await refusal(() => deleteEntry(home.earned.id, asAnn))
    assert.equal(income.message, hidden.message)
  })

  test('files of such an entry stay as they are, whatever writes it', async ({ assert }) => {
    const { asAnn, ben, paidByBen } = home
    await leave(ben)

    const error = await refusal(() =>
      saveWithAttachments(async () => paidByBen, { add: [], removeIds: [1] }, asAnn)
    )
    assert.equal(error.message, 'You cannot change the files of this entry')
  })

  test('an expense that was for them can be changed and keep them, but not get them', async ({
    assert,
  }) => {
    const { asAnn, ann, ben, annBank, food, forBen } = home
    await leave(ben)

    // As the form sends it, and as one without the field does
    for (const forWhom of [ben.id, undefined]) {
      const entry = await updateEntry(forBen.id, spend(annBank, food, 210, forWhom), asAnn)
      assert.deepEqual([entry.amount, entry.personalForId], [210, ben.id])
    }
    const not = 'This person is not in your household'
    const other = await createEntry(spend(annBank, food, 5, ann.id), asAnn)
    for (const write of [
      () => updateEntry(other.id, spend(annBank, food, 5, ben.id), asAnn),
      () => createEntry(spend(annBank, food, 5, ben.id), asAnn),
      () => createScheduledItem(costing('New', food, null, ben.id), asAnn),
      () => updateScheduledItem(home.gym.id, costing('Gym', food, null, ben.id), asAnn),
    ]) {
      const error = await refusal(write)
      assert.deepEqual([error.field, error.message], ['personalForId', not])
    }

    // Once it is someone else's, they do not come back
    await updateEntry(forBen.id, spend(annBank, food, 210, ann.id), asAnn)
    const back = await refusal(() =>
      updateEntry(forBen.id, spend(annBank, food, 210, ben.id), asAnn)
    )
    assert.equal(back.message, not)
  })

  test('a loan with an account of theirs can be repaid, but not changed', async ({ assert }) => {
    const { asAnn, ben, annBank, loan, repaidToBen, repaidToAnn } = home
    const may = async () => {
      const found = (await findLoan(asAnn, loan.id))!
      return loanActions(found, changeableEntries(found.entries))
    }
    const all = { change: true, money: true, delete: true, share: true }
    assert.deepEqual(await may(), all)
    await leave(ben)
    // Who sees it is still theirs to say
    assert.deepEqual(await may(), { change: false, money: false, delete: false, share: true })

    for (const write of [
      () => updateLoan(loan.id, { ...lending(annBank), note: 'New' }, asAnn),
      () => deleteLoan(loan.id, asAnn),
    ]) {
      const error = await refusal(write)
      assert.equal(error.field, 'loan')
      assert.match(error.message, LOAN_HAS_FORMER)
    }
    for (const write of [
      () => updateRepayment(repaidToBen.id, repaying(annBank), asAnn),
      () => deleteRepayment(repaidToBen.id, asAnn),
    ]) {
      const error = await refusal(write)
      assert.deepEqual([error.field, error.message], ['repayment', HAS_FORMER])
    }

    await addRepayment(loan.id, repaying(annBank, 100), asAnn)
    await updateRepayment(repaidToAnn.id, repaying(annBank, 80), asAnn)
    await deleteRepayment(repaidToAnn.id, asAnn)
    const found = (await findLoan(asAnn, loan.id))!
    assert.equal(found.repaid, 160)
  })

  test('a loan that only they could see is hidden until they return', async ({ assert }) => {
    const { asAnn, ben, household, loan, loanOfBen, oldLoan } = home
    const seen = async (member: Member) => {
      const loans = await listLoans(member)
      return loans.map((one) => one.loan.id).sort((a, b) => a - b)
    }
    assert.deepEqual(await seen(asAnn), [loan.id, loanOfBen.id])

    await leave(ben)
    assert.deepEqual(await seen(asAnn), [loan.id])
    assert.isNull(await findLoan(asAnn, loanOfBen.id))
    const error = await refusal(() => deleteLoan(loanOfBen.id, asAnn))
    assert.equal(error.message, 'This loan no longer exists')

    await joinHousehold(household.id, ben)
    assert.includeMembers(await seen(memberFor(await ben.refresh())), [loanOfBen.id, oldLoan.id])
  })

  test('scheduled costs lose their account and are no longer for them', async ({ assert }) => {
    const { asAnn, ben, rent, gym, water, annBank } = home
    const others = await family()
    await leave(ben)

    const costs = async (ids: ScheduledItem[]) => {
      const items = await ScheduledItem.query()
        .whereIn(
          'id',
          ids.map(({ id }) => id)
        )
        .orderBy('id')
      return items.map((item) => [item.accountId, item.accountOwnerId, item.personalForId])
    }
    assert.deepEqual(await costs([rent, gym, water]), [
      [null, null, null],
      [annBank.id, home.ann.id, null],
      [null, null, null],
    ])
    assert.deepEqual(await costs([others.rent, others.gym]), [
      [others.benBank.id, others.ben.id, null],
      [others.annBank.id, others.ann.id, others.ben.id],
    ])
    // They stay the household's to change and pay
    const items = await listScheduledItems(asAnn)
    assert.sameMembers(namesOf(items), ['Gym', 'Rent', 'Water'])
    await water.refresh()
    assert.equal(water.createdBy, ben.id)
    await updateScheduledItem(water.id, { ...costing('Water', home.food, annBank) }, asAnn)
    const { payment: paid } = await markPaid(
      gym.id,
      { ...payment(), fromAccountId: annBank.id },
      asAnn
    )
    assert.isNull(paid.transaction.personalForId)
  })

  test('their own figures no longer count what is planned there', async ({ assert }) => {
    const { asBen, ben, benBank } = home
    await setSavingsTarget(ben, 1_000)
    // One in another household of theirs, on the same account
    const { household: office } = await createOtherHousehold('Office')
    await enter(ben, office)
    const elsewhere = await createScheduledItem(
      costing('Desk', await createCategory({ householdId: office.id }), benBank),
      memberFor(ben)
    )
    const planned = async () => {
      const unpaid = await ownUnpaidOccurrences(ben, { to: monthRange(currentMonth()).end })
      return [...new Set(unpaid.map(({ item }) => item.name))].sort()
    }
    const before = await safeToSpend(ben)
    assert.deepEqual(await planned(), ['Desk', 'Rent', 'Water'])

    await leave(asBen)

    const after = await safeToSpend(ben)
    assert.deepEqual(await planned(), ['Desk'])
    assert.equal(after.scheduled, elsewhere.amount)
    assert.equal(before.scheduled, 3 * 700)
    assert.deepEqual(
      [after.money, after.cardsOwed, after.savings],
      [before.money, before.cardsOwed, before.savings]
    )
  })

  test('a cost that loses its account counts for the member who added it', async ({ assert }) => {
    const { ann, ben, cat } = home
    const scheduled = async () => {
      const [ofAnn, ofCat] = [await safeToSpend(ann), await safeToSpend(cat)]
      return [ofAnn.scheduled, ofCat.scheduled]
    }
    // The gym is on her account, and the rent, which she added too, on that of Ben
    assert.deepEqual(await scheduled(), [700, 0])

    await leave(ben)

    // Water has no account and was added by Ben, so it counts for nobody
    assert.deepEqual(await scheduled(), [1_400, 0])
  })

  test('they are a stranger to it, with what their accounts did there', async ({ assert }) => {
    const { asBen, ben, benBank, household, ann } = home
    const { household: office } = await createOtherHousehold('Office')
    await enter(ben, office)
    const inOffice = memberFor(ben)
    const seen = async () => {
      const { otherEntries, ids } = await listOf(inOffice, { accountId: benBank.id })
      assert.lengthOf(ids, 0)
      return otherEntries
    }
    const before = await seen()
    assert.isTrue(before.every((entry) => entry.household === 'Family'))

    await leave(asBen)

    // Their balance has these, so they still see that much, without a name
    assert.deepEqual(
      await seen(),
      before.map((entry) => ({ ...entry, household: null }))
    )
    assert.lengthOf(before, 7)
    assert.deepEqual(await findMember(ben), inOffice)
    assert.deepEqual(await findMember(ben, household.id), inOffice)
    const own = await householdsOf(ben)
    assert.deepEqual(
      own.map(({ id }) => id),
      [office.id]
    )
    const error = await refusal(() => switchHousehold(household.id, ben))
    assert.equal(error.message, 'You do not belong to this household')
    assert.deepEqual(await accessTo(asBen, [benBank.id, home.annBank.id]), new Map())
    // Someone who is in both, and could see the account in the office
    await enter(ann, office)
    await giveAccess(benBank, memberFor(ann), { view: true })
    const { otherEntries } = await listOf(memberFor(ann), { accountId: benBank.id })
    assert.equal(otherEntries[0].household, 'Family')
  })

  test('another household of theirs opens, or none', async ({ assert }) => {
    const { ben } = home
    const openOf = async () => {
      const { currentHouseholdId } = await User.findOrFail(ben.id)
      return currentHouseholdId
    }
    const { household: office } = await createOtherHousehold('Office')
    const there = memberFor(ben)
    await enter(ben, office)

    // Not the open one, so that stays
    await leave(there)
    assert.equal(await openOf(), office.id)
    await joinHousehold(there.householdId, ben)
    await leave(there)
    assert.isNull(await openOf())
    assert.deepEqual(await findMember(ben), { id: ben.id, householdId: office.id })
    await leave({ id: ben.id, householdId: office.id })
    assert.isNull(await findMember(ben))
    assert.lengthOf(await householdsOf(ben), 0)
  })

  test('rights go both ways, in that household only, and do not return', async ({ assert }) => {
    const { ann, ben, asAnn, asBen, annBank, benBank, household } = home
    const { household: office } = await createOtherHousehold('Office')
    for (const person of [ann, ben]) await enter(person, office)
    await giveAccess(benBank, memberFor(ann), { view: true })
    await giveAccess(annBank, memberFor(ben), { view: true })
    await giveAccess(annBank, home.asCat, { view: true })
    const rows = async () => {
      const all = await AccountPermission.query().orderBy('id')
      return all.map((row) => [row.accountId, row.userId, row.householdId])
    }
    const left = [
      [benBank.id, ann.id, office.id],
      [annBank.id, ben.id, office.id],
      [annBank.id, home.cat.id, household.id],
    ]

    await leave(asBen)
    assert.sameDeepMembers(await rows(), left)
    // The card reminder of the worker asks for these
    assert.sameMembers(await viewersOf(benBank, db.connection()), [ben.id, ann.id])

    const { id } = await HouseholdMember.findByOrFail({
      userId: ben.id,
      householdId: household.id,
    })
    const accounts = await accountsOf(ben)
    await joinHousehold(household.id, ben)

    const again = await HouseholdMember.findOrFail(id)
    assert.isNull(again.leftAt)
    assert.lengthOf(await HouseholdMember.query().where('userId', ben.id), 2)
    assert.sameDeepMembers(await rows(), left)
    assert.lengthOf(await accountsOf(ben), accounts.length)
    const given = await givenAccess(asBen)
    assert.equal(given.size, 0)
    // And they are named as a member again, whose own accounts are there
    const entry = await shown(asBen, home.paidByBen.id)
    assert.deepInclude(entry.fromAccount, { name: 'Ben bank', former: false })
    assert.isTrue(entry.canChange)
    const forAnn = await shown(asAnn, home.paidByBen.id)
    assert.isFalse(forAnn.canChange)
  })

  const accountsOf = ({ id }: User) => Account.query().where('userId', id)

  test('ending it again changes nothing', async ({ assert }) => {
    const { asBen, ben } = home
    await leave(ben)
    const row = () =>
      HouseholdMember.findByOrFail({ userId: ben.id, householdId: asBen.householdId })
    const { leftAt } = await row()

    assert.isFalse(await db.transaction((client) => endMembership(asBen, client)))
    const after = await row()
    assert.equal(after.leftAt!.toISO(), leftAt!.toISO())
  })

  test('they lose its notifications and the pushes on their way', async ({ assert, cleanup }) => {
    const push = await fakePushService(cleanup)
    const { ben, ann, asBen, household, water } = home
    const devices = { ben: push.device(), ann: push.device() }
    await devices.ben.saveFor(ben)
    await devices.ann.saveFor(ann)
    const alert = await db.transaction((client) =>
      saveAlert(
        {
          ...{ kind: 'cost_due', householdId: household.id, scheduledItemId: water.id },
          ...{ name: 'Water', amount: 700, dueOn: '2026-01-02', madeOn: '2026-01-02' },
        },
        { recipients: [ann.id, ben.id], expiresAt: DateTime.now().plus({ hours: 1 }) },
        client
      )
    )
    assert.equal(await unreadCount(ben), 1)

    await leave(asBen)

    assert.equal(await unreadCount(ben), 0)
    const { items, pagination } = await listNotifications(ben)
    assert.deepEqual([items.length, pagination.total], [0, 0])
    assert.equal(await unreadCount(ann), 1)
    await startPushes()
    await deliverAlerts([alert])
    await pushesSettled()
    assert.lengthOf(devices.ben.messages(), 0)
    assert.lengthOf(devices.ann.messages(), 1)
    assert.lengthOf(await PushDelivery.all(), 0)
    assert.lengthOf(await NotificationRecipient.query().where('notificationId', alert.id), 2)
  })

  test('a household they left does not make them someone with several', async ({ assert }) => {
    const { ben, household, water } = home
    const { household: office } = await createOtherHousehold('Office')
    const notification = await Notification.create({
      ...{ kind: 'cost_due', householdId: household.id, scheduledItemId: water.id },
      ...{ name: 'Water', amount: 700, dueOn: '2026-01-02', madeOn: '2026-01-02' },
    })
    await notification.refresh()
    const nameIn = async () => {
      const [message] = await alertMessages([{ notification, userId: ben.id }])
      return message.householdName
    }
    await enter(ben, office)
    assert.equal(await nameIn(), 'Family')
    await leave({ id: ben.id, householdId: office.id })
    assert.isNull(await nameIn())
  })

  test('they can be invited again, and a member cannot', async ({ assert }) => {
    const { asAnn, ben } = home
    const inviteBen = () => invite(ben.email, asAnn, '203.0.113.7', Promise.resolve())
    const member = await refusal(inviteBen)
    assert.equal(member.message, 'This person is already in this household')

    await leave(ben)
    const invitation = await inviteBen()
    await laterWorkSettled()
    assert.equal(invitation.email, ben.email)
  })

  test('nobody is taken for a member by mistake when an old entry is shown', async ({ assert }) => {
    const { ben } = home
    assert.throws(() => isFormer(ben), /withFormer/)
  })
})

/** Everything here goes past the services, so only PostgreSQL can be the one to refuse */
test.group('Someone leaves a household, in the database', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('refuses the owner', async ({ assert }) => {
    const { ann, cat, household, asAnn } = await family()
    const goes = () => db.transaction((client) => endMembership(asAnn, client))
    const error = await refusal(goes)
    assert.equal(error.constraint, 'household_members_owner_stays')

    await household.merge({ ownerId: cat.id }).save()
    assert.isTrue(await goes())
    // And they cannot be given it back
    const back = await refusedByDatabase(() => household.merge({ ownerId: ann.id }).save())
    assert.equal(back.constraint, 'household_members_not_former')
  })

  test('refuses every new row that names them', async ({ assert }) => {
    const home = await family()
    const { ann, ben, household, annBank, benBank, food, salary, loan, rent, forBen } = home
    await leave(ben)
    const householdId = household.id
    const entry = { ...{ householdId, amount: 1, date: '2026-01-01' }, createdBy: ann.id }
    const expense = { ...entry, type: 'expense' as const, categoryId: food.id }
    const income = { ...entry, type: 'income' as const, categoryId: salary.id }
    const item = {
      ...{ householdId, name: 'New', amount: 1, categoryId: food.id, createdBy: ann.id },
      ...{ frequency: 'once' as const, anchorOn: '2026-01-01', nextDueOn: '2026-01-01' },
    }
    const right = {
      ...{ householdId, canView: true, canSpend: false, canManage: false },
      ...{ accountId: annBank.id, ownerId: ann.id, userId: home.cat.id },
    }
    const file = {
      ...{ transactionId: forBen.id, originalName: 'a', mimeType: 'a', size: 1 },
      storagePath: 'a',
    }

    for (const [column, write] of [
      ['from_owner_id', () => insertEntry({ ...expense, fromAccountId: benBank.id })],
      ['to_owner_id', () => insertEntry({ ...income, toAccountId: benBank.id })],
      [
        'created_by',
        () => insertEntry({ ...expense, fromAccountId: annBank.id, createdBy: ben.id }),
      ],
      [
        'personal_for_id',
        () => insertEntry({ ...expense, fromAccountId: annBank.id, personalForId: ben.id }),
      ],
      [
        'created_by',
        () =>
          Loan.create({
            ...{ householdId, person: 'New', direction: 'lent', amount: 1, date: '2026-01-01' },
            ...{ predatesApp: true, createdBy: ben.id },
          }),
      ],
      ['created_by', () => ScheduledItem.create({ ...item, createdBy: ben.id })],
      ['personal_for_id', () => ScheduledItem.create({ ...item, personalForId: ben.id })],
      [
        'account_owner_id',
        () => ScheduledItem.create({ ...item, accountId: benBank.id, accountOwnerId: ben.id }),
      ],
      ['user_id', () => AccountPermission.create({ ...right, userId: ben.id })],
      [
        'owner_id',
        () => AccountPermission.create({ ...right, accountId: benBank.id, ownerId: ben.id }),
      ],
      [
        'invited_by',
        () =>
          db.table('invitations').insert({
            ...{ household_id: householdId, email: 'new@example.com', hash: 'a' },
            ...{ invited_by: ben.id, expires_at: new Date() },
            ...{ created_at: new Date(), updated_at: new Date() },
          }),
      ],
      ['uploaded_by', () => Attachment.create({ ...file, uploadedBy: ben.id })],
      ['id', () => User.query().where('id', ben.id).update({ currentHouseholdId: householdId })],

      // Rows that are there and did not name them, or not with this account
      [
        'from_owner_id',
        () => forBen.merge({ fromAccountId: benBank.id, fromOwnerId: ben.id }).save(),
      ],
      ['created_by', () => Loan.query().where('id', loan.id).update({ createdBy: ben.id })],
      [
        'personal_for_id',
        () => ScheduledItem.query().where('id', rent.id).update({ personalForId: ben.id }),
      ],
      [
        'from_owner_id',
        () =>
          Transaction.query()
            .where('id', home.paidByBen.id)
            .update({ fromAccountId: home.benCash.id }),
      ],
    ] as [string, () => Promise<unknown>][]) {
      const error = await refusedByDatabase(write)
      assert.equal(error.constraint, 'household_members_not_former', `${column}: ${error.message}`)
      assert.equal(error.column, column)
    }
  })

  test('lets rows that named them change otherwise, and forget them', async ({ assert }) => {
    const { ann, ben, paidByBen, paidLastMonth, forBen, loanOfBen, water } = await family()
    await leave(ben)

    await paidByBen.merge({ note: 'New', amount: 5 }).save()
    await paidLastMonth.merge({ note: 'New' }).save()
    // All columns, as a plain update may send them
    await db
      .from('transactions')
      .where('id', forBen.id)
      .update({ personal_for_id: ben.id, household_id: forBen.householdId, note: 'New' })
    await forBen.merge({ personalForId: null }).save()
    await loanOfBen.merge({ note: 'New' }).save()
    await water.merge({ name: 'New', createdBy: ann.id }).save()

    assert.lengthOf(await Transaction.query().where('note', 'New'), 3)
  })
})
