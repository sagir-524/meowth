import Account from '#models/account'
import Category from '#models/category'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import {
  accessTo,
  accountInCharge,
  canSeeEntry,
  cannotSpend,
  refusalToChange,
} from '#services/account_access'
import { findBalance } from '#services/balances'
import { isDate, today } from '#services/dates'
import { isMember, memberIds } from '#services/household_members'
import { queueLimitCheck, spendingOf } from '#services/limit_check_queue'
import { lockPaymentOf, reopenPayment } from '#services/scheduled_payments'
import type { HouseholdRef, Member } from '#services/households'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * The only place that writes income, expense and transfer entries. Loan entries
 * are written by app/services/loans.ts, which uses the checks and the account
 * locks of this file.
 *
 * Households: an entry belongs to the household it was made in, for good. One of
 * another household does not exist here, and neither does an account that no
 * member owns. Every query says so itself, so that no such row is locked either.
 *
 * Rights: every write needs "Add expenses" on the account whose money it is about
 * ("accountInCharge"), in the household that is open. Changing an entry needs
 * it on the account it had as well. Who recorded it does not matter. This is asked
 * once the accounts are locked (see app/services/account_access.ts). Before that,
 * an entry that the member cannot see is refused as one that does not exist.
 *
 * Former members: their accounts do not exist here either, and an entry that has one
 * on either side cannot be changed or deleted. Nobody may be named in a new row once
 * they have left ("household_members.ts").
 *
 * Locking: a cash count must not miss an entry that is being saved. So every
 * write first locks the accounts it affects "for share", and a cash count locks
 * its account "for update", which waits for those writes and makes later ones
 * wait. Foreign keys alone are not enough, because editing only the amount and
 * deleting take no lock on the account. The order is always the entry, then the
 * scheduled item it paid or the loan it belongs to, then accounts by id, then
 * the category, then the members it names, so that two writes cannot block each other.
 * PostgreSQL locks those members "for share" itself as the row is saved, and whoever
 * leaves waits for that ("app/services/leaving.ts").
 *
 * Personal costs: an expense is the household's, unless "personalForId" names the
 * member it was for. That can be anyone in the household, whoever paid, and takes
 * no further right. Other types have none.
 *
 * Limits: every write that adds or changes an expense ends with
 * "queueLimitCheck", so that people are alerted once a limit is reached.
 */

/**
 * The largest single amount, 1,000 crore taka in paisa. Thousands of these can
 * be added up before a balance is no longer a safe integer.
 */
export const MAX_AMOUNT = 1_000_000_000_000

const MAX_ID = 2_147_483_647

export type LedgerField =
  | 'entry'
  | 'type'
  | 'amount'
  | 'date'
  | 'fromAccountId'
  | 'toAccountId'
  | 'categoryId'
  | 'personalForId'
  | 'accountId'
  | 'countedAmount'

/**
 * Thrown for input that breaks a business rule. The message can be shown to
 * people, next to the field. "entry" means the entry itself, not one input.
 */
export class LedgerError extends Error {
  name = 'LedgerError'

  constructor(
    readonly field: LedgerField,
    message: string
  ) {
    super(message)
  }
}

type EntryDetails = {
  /** Paisa */
  amount: number
  /** YYYY-MM-DD, today or earlier */
  date: string
  note: string | null
}

export type EntryInput = EntryDetails &
  (
    | { type: 'income'; toAccountId: number; categoryId: number }
    | {
        type: 'expense'
        fromAccountId: number
        categoryId: number
        /**
         * The person it was for, or null for a household cost. Left out, a new
         * expense is the household's and a changed one stays as it was.
         */
        personalForId?: number | null
      }
    | { type: 'transfer'; fromAccountId: number; toAccountId: number }
  )

/**
 * Pass "client" to make the write part of a larger transaction. It has to use
 * the default isolation level, and its locks last until it ends.
 */
type WriteOptions = { client?: TransactionClientContract }

export async function createEntry(
  input: EntryInput,
  member: Member,
  options: WriteOptions = {}
): Promise<Transaction> {
  const row = toRow(input)

  return inTransaction(options, async (client) => {
    const personalForId = row.personalForId ?? null
    const values = { ...row, personalForId }
    const owners = await checkReferences(member, values, null, client)

    const entry = await Transaction.create(
      { ...values, ...owners, householdId: member.householdId, createdBy: member.id },
      { client }
    )
    await queueLimitCheck(entry, null, client)

    return entry
  })
}

/**
 * Replaces everything about an entry except who created it and its household. The
 * type can change. Only "personalForId" stays as it is when left out, so that a
 * screen without that field cannot make a personal cost the household's.
 */
export async function updateEntry(
  id: number,
  input: EntryInput,
  member: Member,
  options: WriteOptions = {}
): Promise<Transaction> {
  const row = toRow(input)

  return inTransaction(options, async (client) => {
    const entry = await lockEntry(id, member, client)
    // All at once, so that the order is by id
    await lockAccounts(
      member,
      [row.fromAccountId, row.toAccountId, entry.fromAccountId, entry.toAccountId],
      client
    )
    await checkIsThere(member, entry, client)
    const personalForId = row.personalForId === undefined ? entry.personalForId : row.personalForId
    const values = { ...row, personalForId }
    const owners = await checkReferences(member, values, entry, client)

    const before = spendingOf(entry)
    await entry.merge({ ...values, ...owners }).save()
    await queueLimitCheck(entry, before, client)

    return entry
  })
}

/**
 * Deletes an entry and its attachment rows. A scheduled cost that it paid is due
 * again. The result has "attachments" loaded, so that their files can be removed
 * once the transaction is committed.
 */
export async function deleteEntry(
  id: number,
  member: Member,
  options: WriteOptions = {}
): Promise<Transaction> {
  return inTransaction(options, async (client) => {
    const entry = await lockEntry(id, member, client)
    const payment = await lockPaymentOf(entry, client)
    const accounts = await lockAccounts(member, [entry.fromAccountId, entry.toAccountId], client)
    await checkIsThere(member, entry, client)
    await checkCanChange(member, entry, accounts, client)

    if (payment) await reopenPayment(payment, client)
    await entry.load('attachments')
    await entry.delete()

    return entry
  })
}

export type CashCount = {
  /** The balance before the count */
  expected: number
  /** Counted minus expected: negative when cash is missing */
  difference: number
  /** What was recorded to make the balance match, or null if it did already */
  entry: Transaction | null
}

/**
 * Makes the balance of a cash account match the money that was counted, by
 * recording the difference as unrecorded spending or income in the member's
 * household. The expected amount is the real balance, with the entries of all
 * households. So it needs both "See balance" and "Manage" on the account, unless
 * it is one's own.
 */
export async function countCash(
  input: { accountId: number; countedAmount: number },
  member: Member,
  options: WriteOptions = {}
): Promise<CashCount> {
  const { accountId, countedAmount } = input
  if (!Number.isSafeInteger(countedAmount) || countedAmount < 0) {
    throw new LedgerError('countedAmount', 'Enter the amount counted, zero or more')
  }
  if (countedAmount > MAX_AMOUNT) {
    throw new LedgerError('countedAmount', 'The amount is too large')
  }

  return inTransaction(options, async (client) => {
    const account = isId(accountId)
      ? await Account.query({ client })
          .where('id', accountId)
          .whereIn('userId', memberIds(member))
          .forUpdate()
          .first()
      : null
    if (!account) {
      throw new LedgerError('accountId', 'This account does not exist')
    }
    const rights = await accessTo(member, [account.id], client)
    const access = rights.get(account.id)
    // Its owner has left the household while this waited for the account
    if (!access) throw new LedgerError('accountId', 'This account does not exist')
    if (!access.manage) {
      throw new LedgerError('accountId', `You cannot count "${account.name}"`)
    }
    // Whatever was counted, or the answers would tell the balance
    if (!access.view) {
      throw new LedgerError(
        'accountId',
        `You cannot count "${account.name}", because you cannot see its balance`
      )
    }
    if (account.type !== 'cash') {
      throw new LedgerError('accountId', 'Only cash accounts can be counted')
    }
    if (account.archivedAt) {
      throw new LedgerError('accountId', `"${account.name}" is archived`)
    }

    // A separate query after the lock, so that it sees what the lock waited for
    const { balance: expected } = (await findBalance(accountId, { client }))!
    const difference = countedAmount - expected
    if (difference === 0) {
      return { expected, difference, entry: null }
    }

    const { householdId } = member
    const short = difference < 0
    const category = await Category.query({ client })
      .where({
        householdId,
        systemKey: short ? 'unrecorded_cash_expense' : 'unrecorded_cash_income',
      })
      .firstOrFail()
    const entry = await Transaction.create(
      {
        type: short ? 'expense' : 'income',
        amount: Math.abs(difference),
        date: today(),
        householdId,
        fromAccountId: short ? accountId : null,
        fromOwnerId: short ? account.userId : null,
        toAccountId: short ? null : accountId,
        toOwnerId: short ? null : account.userId,
        categoryId: category.id,
        note: null,
        createdBy: member.id,
      },
      { client }
    )
    await queueLimitCheck(entry, null, client)

    return { expected, difference, entry }
  })
}

type EntryRow = EntryDetails & {
  type: EntryInput['type']
  fromAccountId: number | null
  toAccountId: number | null
  categoryId: number | null
  /** Undefined only for an expense that did not say */
  personalForId?: number | null
}

/** The amount and date rules of every entry, loan entries too */
export function checkAmountAndDate(amount: number, date: string) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new LedgerError('amount', 'Enter an amount greater than zero')
  }
  if (amount > MAX_AMOUNT) {
    throw new LedgerError('amount', 'The amount is too large')
  }
  if (!isDate(date)) {
    throw new LedgerError('date', 'Enter a valid date')
  }
  if (date > today()) {
    throw new LedgerError('date', 'The date cannot be in the future')
  }
}

/**
 * Checks what needs no database, and sets the columns a type does not use to
 * null
 */
function toRow(input: EntryInput): EntryRow {
  const { amount, date } = input
  checkAmountAndDate(amount, date)

  const details = { amount, date, note: input.note?.trim() || null }
  switch (input.type) {
    case 'income': {
      const { type, toAccountId, categoryId } = input
      return {
        ...details,
        type,
        fromAccountId: null,
        toAccountId,
        categoryId,
        personalForId: null,
      }
    }
    case 'expense': {
      const { type, fromAccountId, categoryId, personalForId } = input
      return { ...details, type, fromAccountId, toAccountId: null, categoryId, personalForId }
    }
    case 'transfer': {
      const { type, fromAccountId, toAccountId } = input
      if (fromAccountId === toAccountId) {
        throw new LedgerError('toAccountId', 'Choose two different accounts')
      }
      return {
        ...details,
        type,
        fromAccountId,
        toAccountId,
        categoryId: null,
        personalForId: null,
      }
    }
    default:
      throw new LedgerError('type', 'Choose income, expense or transfer')
  }
}

/**
 * Locks and checks the accounts and category of a new or changed entry. An
 * entry can keep an archived account or category it already has. The category
 * has to be one of the member's household, and so has the person it was for.
 * Returns the owners of the accounts.
 */
async function checkReferences(
  member: Member,
  row: EntryRow,
  current: Transaction | null,
  client: TransactionClientContract
): Promise<Owners> {
  const { householdId } = member
  const owners = await checkAccounts(member, row, current, client)

  if (row.categoryId === null) {
    return owners
  }

  const category = isId(row.categoryId)
    ? await Category.query({ client }).where({ id: row.categoryId, householdId }).forShare().first()
    : null
  if (!category) {
    throw new LedgerError('categoryId', 'This category does not exist')
  }
  if (category.kind !== row.type) {
    throw new LedgerError('categoryId', `"${category.name}" is not an ${row.type} category`)
  }
  if (category.archivedAt && category.id !== current?.categoryId) {
    throw new LedgerError('categoryId', `"${category.name}" is archived. Choose another category`)
  }
  await checkPerson(member, row.personalForId ?? null, client, current?.personalForId)

  return owners
}

/**
 * Refuses a person from elsewhere, or who has left, like one who does not exist. The
 * one it had can stay, whoever that is.
 */
export async function checkPerson(
  household: HouseholdRef,
  personalForId: number | null,
  client: TransactionClientContract,
  current?: number | null
) {
  if (personalForId === null || personalForId === current) return
  if (!isId(personalForId) || !(await isMember(household, personalForId, client))) {
    throw new LedgerError('personalForId', 'This person is not in your household')
  }
}

type Sides = Pick<EntryRow, 'fromAccountId' | 'toAccountId'>

/** Whose the accounts of an entry are. Every row has them beside the accounts. */
type Owners = { fromOwnerId: number | null; toOwnerId: number | null }

/**
 * Locks "for share" and checks the accounts of a new or changed entry, and
 * locks the ones it had. It can keep an archived account it already has. The
 * member needs "Add expenses" on the account in charge, and on the one that was.
 * Returns the owners, which have to be saved with the accounts.
 */
export async function checkAccounts(
  member: Member,
  row: Sides,
  current: Transaction | null,
  client: TransactionClientContract
): Promise<Owners> {
  const currentAccounts = [current?.fromAccountId, current?.toAccountId]
  const accounts = await lockAccounts(
    member,
    [row.fromAccountId, row.toAccountId, ...currentAccounts],
    client
  )
  if (current) await checkCanChange(member, current, accounts, client)
  const access = await accessTo(member, [row.fromAccountId, row.toAccountId], client)

  for (const field of ['fromAccountId', 'toAccountId'] as const) {
    const id = row[field]
    if (id === null) {
      continue
    }

    const account = accounts.find((item) => item.id === id)
    // Without access, its owner has left the household while this waited for the lock
    if (!account || !access.has(id)) {
      throw new LedgerError(field, 'This account does not exist')
    }
    if (id === accountInCharge(row) && !access.get(id)?.spend) {
      throw new LedgerError(field, cannotSpend(account))
    }
    if (account.archivedAt && !currentAccounts.includes(id)) {
      throw new LedgerError(field, `"${account.name}" is archived. Choose another account`)
    }
  }

  const ownerOf = (id: number | null) => accounts.find((item) => item.id === id)?.userId ?? null
  return { fromOwnerId: ownerOf(row.fromAccountId), toOwnerId: ownerOf(row.toAccountId) }
}

const HAS_FORMER =
  'This entry cannot be changed or deleted, because it is on an account of someone who has left the household'

/**
 * Refuses to change or delete an entry without "Add expenses" on its account, or with
 * an account of a former member. Call it with the accounts of the entry locked.
 */
export async function checkCanChange(
  member: Member,
  entry: Sides,
  accounts: Account[],
  client: TransactionClientContract
) {
  const refused = await refusalToChange(member, entry, client)
  if (refused === null) return
  // Their account is not named, as it could have got a new name since
  if (refused === 'former') throw new LedgerError('entry', HAS_FORMER)

  const name = accounts.find((account) => account.id === accountInCharge(entry))?.name
  throw new LedgerError(
    'entry',
    `You cannot change or delete this entry, because you cannot add expenses to "${name}"`
  )
}

const GONE = 'This entry no longer exists'
const OF_A_LOAN = 'This entry belongs to a loan. Change it from the loan instead'

/** Loan entries too, so that "checkIsThere" can say the right thing about them */
async function lockEntry(
  id: number,
  { householdId }: HouseholdRef,
  client: TransactionClientContract
) {
  const entry = isId(id)
    ? await Transaction.query({ client }).where({ id, householdId }).forUpdate().first()
    : null
  if (!entry) throw new LedgerError('entry', GONE)

  return entry
}

/**
 * Refuses an entry that the member cannot see like one that does not exist, and a
 * loan entry they can see with where to change it. Call it with the accounts of
 * the entry locked, and before anything else is said about it. "withoutLoan" is for a
 * repayment of a loan that nobody can see any more.
 */
export async function checkIsThere(
  member: Member,
  entry: Transaction,
  client: TransactionClientContract,
  { withoutLoan = false } = {}
) {
  if (!(await canSeeEntry(member, entry, client))) throw new LedgerError('entry', GONE)
  if (entry.type === 'loan' && !withoutLoan) throw new LedgerError('entry', OF_A_LOAN)
}

/** Accounts that no current member of the household owns are passed over */
export function lockAccounts(
  household: HouseholdRef,
  ids: (number | null | undefined)[],
  client: TransactionClientContract
) {
  return Account.query({ client })
    .whereIn('id', ids.filter(isId))
    .whereIn('userId', memberIds(household))
    .orderBy('id')
    .forShare()
}

/**
 * Whether a value fits an id column. Others would be a database error, which
 * also ends the transaction around it.
 */
export function isId(id: unknown): id is number {
  return Number.isInteger(id) && Number(id) > 0 && Number(id) <= MAX_ID
}

function inTransaction<T>(
  { client }: WriteOptions,
  write: (client: TransactionClientContract) => Promise<T>
): Promise<T> {
  return client ? write(client) : db.transaction(write)
}
