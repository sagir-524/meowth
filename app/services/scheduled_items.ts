import Account from '#models/account'
import Category from '#models/category'
import ScheduledItem from '#models/scheduled_item'
import ScheduledPayment from '#models/scheduled_payment'
import db from '@adonisjs/lucid/services/db'
import { addDays, isDate, today, type Frequency } from '#services/dates'
import { accessTo, cannotSpend } from '#services/account_access'
import { checkPerson, createEntry, isId, LedgerError, MAX_AMOUNT } from '#services/ledger'
import { householdIdsOf, memberIds } from '#services/household_members'
import { saveNextDue, unpaidDates } from '#services/scheduled_payments'
import type { HouseholdRef, Member, PersonRef } from '#services/households'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Scheduled costs: rent, bills and subscriptions. They are only plans. One
 * becomes an expense when it is marked as paid, once for each due date.
 *
 * Households: an item belongs to the household it was made in, for good, with its
 * category and the expenses that pay it. One of another household does not exist
 * here. Every query says so itself, so that no such row is locked either.
 *
 * Rights: the plans are the household's, so every member can add, change and
 * delete them. Setting another account needs "Add expenses" on it, and so does
 * paying from one, which the ledger checks.
 *
 * Locking: every change locks the item "for update" first, then accounts, then
 * the category, which is the ledger's order (see app/services/ledger.ts).
 */

const FREQUENCIES: Frequency[] = ['once', 'weekly', 'monthly', 'yearly']

/** A typing mistake in the year would make hundreds of due dates */
const MAX_DAYS_AGO = 2 * 366
const MAX_DAYS_AHEAD = 10 * 366

export type ScheduledItemField =
  | 'item'
  | 'name'
  | 'amount'
  | 'categoryId'
  | 'personalForId'
  | 'accountId'
  | 'frequency'
  | 'nextDueOn'
  | 'dueOn'
  | 'date'
  | 'fromAccountId'

/**
 * Thrown for input that breaks a business rule. The message can be shown to
 * people, next to the field. "item" means the scheduled cost itself, and
 * "dueOn", "date" and "fromAccountId" are fields of a payment.
 */
export class ScheduledItemError extends Error {
  name = 'ScheduledItemError'

  constructor(
    readonly field: ScheduledItemField,
    message: string
  ) {
    super(message)
  }
}

export type ScheduledItemInput = {
  name: string
  /** Paisa */
  amount: number
  /** An expense category */
  categoryId: number
  /**
   * The member it is for, or null for a household cost. Left out, a new item is
   * the household's and a changed one stays as it was.
   */
  personalForId?: number | null
  /** The account it is usually paid from */
  accountId: number | null
  frequency: Frequency
  /** YYYY-MM-DD, also in the past. Null only for a one-off that stays paid. */
  nextDueOn: string | null
  note: string | null
}

export type PaymentInput = {
  /** The due date it pays, so that a second press cannot pay the next one */
  dueOn: string
  /** Paisa. Bills vary, so it can differ from the item's amount. */
  amount: number
  /** The day it was paid, today or earlier */
  date: string
  fromAccountId: number
  /** Of the expense. The item's name if left out. */
  note?: string | null
}

export type PaymentResult = {
  /** With "transaction" loaded */
  payment: ScheduledPayment
  /** True if this due date was paid before, so that nothing was written */
  alreadyPaid: boolean
}

export type UnpaidOccurrence = {
  /** With "category", "account" and "personalFor" loaded */
  item: ScheduledItem
  dueOn: string
}

/** Pass "client" to make the write part of a larger transaction */
type WriteOptions = { client?: TransactionClientContract }

/** Tests pass their own "now" */
type ScheduleOptions = WriteOptions & { now?: Date }

/**
 * Every item of the household with its category and account, the next due first
 * and paid one-offs last
 */
export function listScheduledItems({ householdId }: HouseholdRef): Promise<ScheduledItem[]> {
  return ScheduledItem.query()
    .where({ householdId })
    .preload('category', (category) => category.preload('parent'))
    .preload('account', (account) => account.preload('user'))
    .preload('personalFor')
    .orderByRaw('next_due_on nulls last, lower(name), id')
}

export async function createScheduledItem(
  input: ScheduledItemInput,
  member: Member,
  options: ScheduleOptions = {}
): Promise<ScheduledItem> {
  const details = toDetails(input)
  const dueOn = checkDueDate(input.nextDueOn, options.now)

  return inTransaction(options, async (client) => {
    const personalForId = input.personalForId ?? null
    const accountOwnerId = await checkReferences(member, input, null, client)

    return ScheduledItem.create(
      {
        ...details,
        personalForId,
        accountOwnerId,
        anchorOn: dueOn,
        nextDueOn: dueOn,
        householdId: member.householdId,
        createdBy: member.id,
      },
      { client }
    )
  })
}

/**
 * Changes an item. A new due date or frequency starts its schedule afresh from
 * that date. Otherwise the schedule stays as it is, so that a cost of the 31st
 * which is now due on 28 February still returns to the 31st.
 */
export async function updateScheduledItem(
  id: number,
  input: ScheduledItemInput,
  member: Member,
  options: ScheduleOptions = {}
): Promise<ScheduledItem> {
  const details = toDetails(input)

  return inTransaction(options, async (client) => {
    const item = await lockItem(id, member, client)
    const accountOwnerId = await checkReferences(member, input, item, client)

    if (input.nextDueOn !== item.nextDueOn || input.frequency !== item.frequency) {
      const dueOn = checkDueDate(input.nextDueOn, options.now)
      const payments = () => ScheduledPayment.query({ client }).where('scheduledItemId', item.id)

      // Also when someone paid it while this form was open
      if (await payments().where({ dueOn }).whereNotNull('transactionId').first()) {
        throw new ScheduledItemError('nextDueOn', 'This cost is already paid for that date')
      }
      await payments().whereNull('transactionId').delete()
      item.merge({ anchorOn: dueOn, nextDueOn: dueOn })
    }

    if (input.personalForId !== undefined) item.personalForId = input.personalForId

    return item.merge({ ...details, accountOwnerId }).save()
  })
}

/** Removes an item. The expenses that paid it stay. */
export async function deleteScheduledItem(
  id: number,
  member: Member,
  options: WriteOptions = {}
): Promise<ScheduledItem> {
  return inTransaction(options, async (client) => {
    const item = await lockItem(id, member, client)
    await item.delete()

    return item
  })
}

/**
 * For someone who leaves the household ("leaving.ts"): its costs that were set to their
 * account have none after that, and those that were for them are the household's.
 * Everything else about the costs stays, also who added them.
 */
export async function releaseScheduledItems(
  { id, householdId }: Member,
  client: TransactionClientContract
): Promise<void> {
  const items = await itemsNaming({ id, householdId }, client).orderBy('id').forUpdate()

  for (const item of items) {
    if (item.accountOwnerId === id) item.merge({ accountId: null, accountOwnerId: null })
    if (item.personalForId === id) item.personalForId = null
    await item.save()
  }
}

/** Whether there are costs that "releaseScheduledItems" would change. Locks nothing. */
export async function hasScheduledItems(
  member: Member,
  client: TransactionClientContract
): Promise<boolean> {
  return (await itemsNaming(member, client).first()) !== null
}

/** Those that are set to an account of the member, or are for them */
function itemsNaming({ id, householdId }: Member, client: TransactionClientContract) {
  return ScheduledItem.query({ client })
    .where({ householdId })
    .where((theirs) => theirs.where('accountOwnerId', id).orWhere('personalForId', id))
}

/** Whether a cost of the household that is still to be paid is set to an account of theirs */
export async function isAccountPlanned({ id, householdId }: Member): Promise<boolean> {
  const item = await ScheduledItem.query()
    .where({ householdId, accountOwnerId: id })
    .whereNotNull('nextDueOn')
    .first()

  return item !== null
}

/**
 * Records the expense for the next due date and moves on to the one after it.
 * Repeating it for the same date changes nothing, however close together.
 */
export async function markPaid(
  itemId: number,
  input: PaymentInput,
  member: Member,
  options: WriteOptions = {}
): Promise<PaymentResult> {
  const { dueOn, amount, date, fromAccountId } = input
  if (!isDate(dueOn)) {
    throw new ScheduledItemError('dueOn', 'Choose the due date that was paid')
  }

  return inTransaction(options, async (client) => {
    const item = await lockItem(itemId, member, client)

    // A separate query after the lock, so that it sees what the lock waited for
    const payment = await ScheduledPayment.query({ client })
      .where({ scheduledItemId: item.id, dueOn })
      .preload('transaction')
      .first()
    if (payment && payment.transactionId !== null) return { payment, alreadyPaid: true }

    if (dueOn !== item.nextDueOn) {
      throw new ScheduledItemError(
        'dueOn',
        `"${item.name}" is not next due on this date. Reload the page and try again`
      )
    }

    const entry = await fromLedger(() =>
      createEntry(
        {
          type: 'expense',
          amount,
          date,
          fromAccountId,
          categoryId: item.categoryId,
          personalForId: item.personalForId,
          note: input.note === undefined ? item.name : input.note,
        },
        member,
        { client }
      )
    )
    // The row is there already if an earlier expense for this date was deleted
    const saved = await ScheduledPayment.updateOrCreate(
      { scheduledItemId: item.id, dueOn },
      { transactionId: entry.id, householdId: item.householdId },
      { client }
    )
    saved.$setRelated('transaction', entry)
    await saveNextDue(item, client)

    return { payment: saved, alreadyPaid: false }
  })
}

/**
 * Every due date of a household in a period that is not paid, the oldest first.
 * Without "from", it includes everything overdue. An item can be in it several
 * times.
 *
 * "lock" keeps the items from being paid, changed or deleted until the
 * transaction of "client" ends.
 */
export async function unpaidOccurrences(
  { householdId }: HouseholdRef,
  period: { from?: string; to: string },
  { client, lock = false }: WriteOptions & { lock?: boolean } = {}
): Promise<UnpaidOccurrence[]> {
  const items = await dueBy(period.to, client)
    .where({ householdId })
    .preload('category')
    .preload('account')
    .preload('personalFor')
    .if(lock, (query) => query.forShare())

  return datesOf(items, period)
}

/**
 * The same for the costs that are a person's own, in all their households: those
 * set to an account they own, whoever added them, and those without an account
 * that they added. Those of a household that they have left are no longer their
 * business. Only "payments" is loaded on the items.
 */
export async function ownUnpaidOccurrences(
  { id }: PersonRef,
  period: { from?: string; to: string }
): Promise<UnpaidOccurrence[]> {
  const items = await dueBy(period.to)
    .whereIn('householdId', householdIdsOf({ id }))
    .where((own) =>
      own
        .where('accountOwnerId', id)
        .orWhere((without) => without.whereNull('accountId').where('createdBy', id))
    )

  return datesOf(items, period)
}

/** The items with a date that may be unpaid up to "to", with their payments */
function dueBy(to: string, client?: TransactionClientContract) {
  return ScheduledItem.query({ client })
    .where('nextDueOn', '<=', to)
    .preload('payments')
    .orderBy('id')
}

function datesOf(items: ScheduledItem[], period: { from?: string; to: string }) {
  return items
    .flatMap((item) => unpaidDates(item, item.payments, period).map((dueOn) => ({ item, dueOn })))
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.item.name.localeCompare(b.item.name))
}

/** Checks what needs no database */
function toDetails(input: ScheduledItemInput) {
  const name = input.name.trim()
  const { amount, categoryId, accountId, frequency } = input
  if (!name) throw new ScheduledItemError('name', 'Enter the name')
  if (name.length > 100) {
    throw new ScheduledItemError('name', 'The name must be 100 characters or fewer')
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ScheduledItemError('amount', 'Enter an amount greater than zero')
  }
  if (amount > MAX_AMOUNT) throw new ScheduledItemError('amount', 'The amount is too large')
  if (!FREQUENCIES.includes(frequency)) {
    throw new ScheduledItemError('frequency', 'Choose how often it is due')
  }

  return { name, amount, categoryId, accountId, frequency, note: input.note?.trim() || null }
}

function checkDueDate(date: string | null, now?: Date): string {
  if (date === null || !isDate(date)) {
    throw new ScheduledItemError('nextDueOn', 'Enter the next due date')
  }
  if (date < addDays(today(now), -MAX_DAYS_AGO)) {
    throw new ScheduledItemError('nextDueOn', 'This date is too long ago')
  }
  if (date > addDays(today(now), MAX_DAYS_AHEAD)) {
    throw new ScheduledItemError('nextDueOn', 'This date is too far away')
  }

  return date
}

/**
 * Locks and checks the account, which a member has to own, the category, and the
 * person it is for, who has to be a member. An item can keep archived ones, and an
 * account that this member may not use. Returns the owner of the account, which has
 * to be saved with it.
 */
async function checkReferences(
  member: Member,
  { accountId, categoryId, personalForId }: ScheduledItemInput,
  current: ScheduledItem | null,
  client: TransactionClientContract
): Promise<number | null> {
  const { householdId } = member
  let ownerId: number | null = null
  if (accountId !== null) {
    const account = isId(accountId)
      ? await Account.query({ client })
          .where('id', accountId)
          .whereIn('userId', memberIds({ householdId }))
          .forShare()
          .first()
      : null
    const access = await accessTo(member, [accountId], client)
    // Without access, its owner has left the household while this waited for the lock
    if (!account || !access.has(accountId)) {
      throw new ScheduledItemError('accountId', 'This account does not exist')
    }
    if (accountId !== current?.accountId && !access.get(accountId)?.spend) {
      throw new ScheduledItemError('accountId', cannotSpend(account))
    }
    if (account.archivedAt && accountId !== current?.accountId) {
      throw new ScheduledItemError(
        'accountId',
        `"${account.name}" is archived. Choose another account`
      )
    }
    ownerId = account.userId
  }

  const category = isId(categoryId)
    ? await Category.query({ client }).where({ id: categoryId, householdId }).forShare().first()
    : null
  if (!category) throw new ScheduledItemError('categoryId', 'This category does not exist')
  if (category.kind !== 'expense') {
    throw new ScheduledItemError('categoryId', `"${category.name}" is not an expense category`)
  }
  if (category.archivedAt && categoryId !== current?.categoryId) {
    throw new ScheduledItemError(
      'categoryId',
      `"${category.name}" is archived. Choose another category`
    )
  }
  await fromLedger(() => checkPerson(member, personalForId ?? null, client, current?.personalForId))

  return ownerId
}

async function lockItem(
  id: number,
  { householdId }: HouseholdRef,
  client: TransactionClientContract
) {
  const item = isId(id)
    ? await ScheduledItem.query({ client }).where({ id, householdId }).forUpdate().first()
    : null
  if (!item) throw new ScheduledItemError('item', 'This scheduled cost no longer exists')

  return item
}

/** Gives the ledger's errors as this service's own */
async function fromLedger<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error

    const { field, message } = error
    if (
      field === 'amount' ||
      field === 'date' ||
      field === 'fromAccountId' ||
      field === 'personalForId'
    ) {
      throw new ScheduledItemError(field, message)
    }
    // A payment has no field for the category, which was archived since
    throw new ScheduledItemError('item', `${message} for this scheduled cost first`)
  }
}

function inTransaction<T>(
  { client }: WriteOptions,
  write: (client: TransactionClientContract) => Promise<T>
): Promise<T> {
  return client ? write(client) : db.transaction(write)
}
