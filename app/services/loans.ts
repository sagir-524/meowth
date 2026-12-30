import type Account from '#models/account'
import Loan from '#models/loan'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import {
  accountInCharge,
  canManageLoan,
  canSeeLoan,
  hasFormerAccount,
  onlyLoansLostWith,
  onlyLostLoans,
  onlyVisibleLoans,
} from '#services/account_access'
import { retryDeadlocks } from '#services/deadlocks'
import { addDays, dateText, isDate, today } from '#services/dates'
import {
  checkAccounts,
  checkAmountAndDate,
  checkCanChange,
  checkIsThere as checkEntryIsThere,
  isId,
  LedgerError,
  lockAccounts,
} from '#services/ledger'
import { isFormer, lockMembers, withFormer } from '#services/household_members'
import { formatTaka } from '#services/money'
import { entriesWithDetails } from '#services/transactions'
import type { HouseholdRef, Member } from '#services/households'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Money lent and borrowed. The only place that writes loans and their entries:
 * the "opening" one, when the money changed hands, and the repayments. Neither
 * is income or spending, so they have no category and never queue limit checks.
 *
 * A loan that predates the app has no opening entry, because the accounts'
 * opening balances include it already. Its amount is what was still owed then.
 *
 * What is outstanding is the amount minus the repayments, and a loan is settled
 * once that is zero. Neither is stored.
 *
 * Locking: every change locks the entry it changes "for update", then the loan
 * "for update", then accounts by id "for share", which is the ledger's order
 * (see app/services/ledger.ts). A new repayment has no entry yet and starts
 * with the loan. Holding the loan, nothing else can add to its repayments, so
 * they are read after that lock, in a query of their own, which sees what the
 * lock waited for.
 *
 * Rights: changing or deleting a loan needs the right to manage it ("canManageLoan").
 * Writing a loan entry needs "Add expenses" on its account, whichever way the money
 * goes. So changing the amount, date, direction or account of a loan needs both, as
 * that changes its opening entry, and deleting it needs that right on the accounts of
 * all its entries. Whoever sees a loan can repay it.
 * A loan with an entry on an account of someone who has left the household can no
 * longer be changed or deleted, and neither can that entry. It can still be repaid.
 * "deleteLostRepayment" is for a loan that nobody will ever see again.
 *
 * Who sees it: whoever added it, those it is shared with ("loan_sharing.ts") and,
 * unless it predates the app, those who can view an account that one of its entries is
 * on ("canSeeLoan"). They see all of it. For anyone else it does not exist: it is in no
 * list or total, and every write refuses it like one that is gone, before anything that
 * would tell an amount ("checkIsThere").
 *
 * Households: a loan belongs to the household it was made in, for good, with all
 * its entries. One of another household does not exist here. Every query says so
 * itself, so that no such row is locked either.
 */

export type LoanDirection = Loan['direction']

/** A typing mistake in the year of a due date */
const MAX_DAYS_AHEAD = 10 * 366

export type LoanField =
  | 'loan'
  | 'repayment'
  | 'person'
  | 'direction'
  | 'amount'
  | 'date'
  | 'dueOn'
  | 'note'
  | 'accountId'
  | 'people'

/**
 * Thrown for input that breaks a business rule. The message can be shown to
 * people, next to the field. "loan" and "repayment" mean the thing itself, and
 * "people" those it is shared with.
 */
export class LoanError extends Error {
  name = 'LoanError'

  constructor(
    readonly field: LoanField,
    message: string
  ) {
    super(message)
  }
}

export type LoanInput = {
  /** Who it was lent to or borrowed from */
  person: string
  direction: LoanDirection
  /** Paisa. For a loan that predates the app, what was still owed. */
  amount: number
  /** YYYY-MM-DD, the day it was made, today or earlier */
  date: string
  /** Not before "date" */
  dueOn: string | null
  note: string | null
  /**
   * Where the money left from or arrived in. Required unless the loan predates
   * the app, which ignores it.
   */
  accountId: number | null
}

export type NewLoanInput = LoanInput & {
  /** Cannot be changed later */
  predatesApp: boolean
}

export type RepaymentInput = {
  /** Paisa, at most what is outstanding */
  amount: number
  /** YYYY-MM-DD, from the day of the loan to today */
  date: string
  /** Where it arrived, for money lent, or left from, for money borrowed */
  accountId: number
  note: string | null
}

export type SavedLoan = {
  loan: Loan
  /** Null for a loan that predates the app */
  opening: Transaction | null
}

export type DeletedLoan = SavedLoan & {
  /** Files of the opening entry. Pass them to "removeFiles" after the commit. */
  storagePaths: string[]
}

export type LoanSummary = {
  /** With its creator, loaded "withFormer" */
  loan: Loan
  /** Paisa */
  repaid: number
  outstanding: number
  settled: boolean
}

export type LoanDetails = LoanSummary & {
  /** Newest first, with all that "TransactionTransformer" needs */
  entries: Transaction[]
  /** Whether the member may manage it, for "loanActions" */
  manage: boolean
}

export type LoanTotals = {
  /** Paisa outstanding on money lent */
  owedToUs: number
  /** Paisa outstanding on money borrowed */
  owedByUs: number
}

/**
 * Pass "client" to make the write part of a larger transaction. It has to use
 * the default isolation level, and its locks last until it ends.
 */
type WriteOptions = { client?: TransactionClientContract }

type ReadOptions = { client?: QueryClientContract }

/**
 * Saves a loan and, unless it predates the app, its opening entry. To attach
 * files to that entry:
 *
 *   saveWithAttachments(
 *     async (client) => (await createLoan(input, member, { client })).opening!,
 *     changes,
 *     member
 *   )
 *
 * A loan that predates the app has no entry to attach them to.
 */
export async function createLoan(
  input: NewLoanInput,
  member: Member,
  options: WriteOptions = {}
): Promise<SavedLoan> {
  const details = toDetails(input)
  const { predatesApp } = input

  return inTransaction(options, async (client) => {
    // Before anything is written, so that a refusal leaves a caller's
    // transaction as it was
    let accountId: number | null = null
    let owners = null
    if (!predatesApp) {
      accountId = checkAccountId(input.accountId)
      const row = sides(details.direction, 'opening', accountId)
      owners = await fromLedger(() => checkAccounts(member, row, null, client))
    }

    const loan = await Loan.create(
      {
        ...{ ...details, predatesApp, sharedWithEveryone: false },
        ...{ householdId: member.householdId, createdBy: member.id },
      },
      { client }
    )
    if (predatesApp) return { loan, opening: null }

    const opening = await Transaction.create(
      {
        ...openingRow(loan, accountId),
        ...owners,
        householdId: member.householdId,
        createdBy: member.id,
      },
      { client }
    )

    return { loan, opening }
  })
}

/**
 * Changes a loan and its opening entry together. To change that entry's files,
 * use "saveWithAttachments" as with "createLoan".
 *
 * Without a change of the amount, date, direction or account, the opening entry only gets
 * the new note, and nothing is asked about its account. The account always has to be
 * given, as one that is missing could also be a mistake.
 */
export async function updateLoan(
  id: number,
  input: LoanInput,
  member: Member,
  options: WriteOptions = {}
): Promise<SavedLoan> {
  const details = toDetails(input)

  return inTransaction(options, async (client) => {
    const opening = await lockOpening(id, member, client)
    const loan = await lockLoan(id, member, client)
    const { entries } = await checkIsThere(member, loan, input.accountId, client)
    await checkCanManage(member, loan, client)
    await checkNoFormer(member, entries, client)

    let owners = null
    if (opening && movesMoney(opening, loan, details, checkAccountId(input.accountId))) {
      const row = sides(details.direction, 'opening', checkAccountId(input.accountId))
      owners = await fromLedger(() => checkAccounts(member, row, opening, client), 'loan')
    } else {
      // Asked here, as "checkAccounts" would have refused someone who has just left
      await checkIsMember(member, client)
    }

    const { total, first } = await repaymentsOf(loan.id, client)
    if (total > 0 && details.direction !== loan.direction) {
      throw new LoanError(
        'direction',
        'There are repayments, so lent and borrowed cannot be swapped'
      )
    }
    if (details.amount < total) {
      throw new LoanError(
        'amount',
        `${taka(total)} has been repaid already, so the amount cannot be less`
      )
    }
    if (first !== null && details.date > first) {
      throw new LoanError(
        'date',
        `There is a repayment on ${dateText(first)}, so the loan cannot be dated after that`
      )
    }
    loan.merge(details)

    if (opening) {
      await opening.merge({ ...openingRow(loan, input.accountId), ...owners }).save()
    }
    await loan.save()

    return { loan, opening }
  })
}

/** Removes a loan without repayments, with its opening entry and that one's files */
export async function deleteLoan(
  id: number,
  member: Member,
  options: WriteOptions = {}
): Promise<DeletedLoan> {
  const write = async (client: TransactionClientContract) => {
    const opening = await lockOpening(id, member, client)
    const loan = await lockLoan(id, member, client)

    // Holding the loan, no other entry can be added to it
    const { entries, accounts } = await checkIsThere(member, loan, null, client)
    await checkCanManage(member, loan, client)
    await checkNoFormer(member, entries, client)
    for (const entry of entries) {
      await fromLedger(() => checkCanChange(member, entry, accounts, client), 'loan')
    }
    // One from before the app has no entry that would tell that they have just left
    await checkIsMember(member, client)

    const { total } = await repaymentsOf(loan.id, client)
    if (total > 0) {
      throw new LoanError('loan', 'Delete the repayments first')
    }

    let storagePaths: string[] = []
    if (opening) {
      await opening.load('attachments')
      storagePaths = opening.attachments.map((file) => file.storagePath)
      await opening.delete()
    }
    await loan.delete()

    return { loan, opening, storagePaths }
  }

  // Its notifications go with it, which "markAllRead" locks in no order
  return options.client ? write(options.client) : retryDeadlocks(() => db.transaction(write))
}

/**
 * Records money paid back. The result fits "saveWithAttachments":
 *
 *   saveWithAttachments(
 *     (client) => addRepayment(loanId, input, member, { client }),
 *     changes,
 *     member
 *   )
 */
export async function addRepayment(
  loanId: number,
  input: RepaymentInput,
  member: Member,
  options: WriteOptions = {}
): Promise<Transaction> {
  await fromLedger(async () => checkAmountAndDate(input.amount, input.date))

  return inTransaction(options, async (client) => {
    const loan = await lockLoan(loanId, member, client)
    await checkIsThere(member, loan, input.accountId, client)
    const moved = sides(loan.direction, 'repayment', checkAccountId(input.accountId))
    const owners = await fromLedger(() => checkAccounts(member, moved, null, client))
    const { total } = await repaymentsOf(loan.id, client)
    const row = repaymentRow(loan, input, loan.amount - total)

    return Transaction.create(
      { ...row, ...owners, householdId: member.householdId, createdBy: member.id },
      { client }
    )
  })
}

/** Replaces everything about a repayment except its loan and who recorded it */
export async function updateRepayment(
  entryId: number,
  input: RepaymentInput,
  member: Member,
  options: WriteOptions = {}
): Promise<Transaction> {
  await fromLedger(async () => checkAmountAndDate(input.amount, input.date))

  return inTransaction(options, async (client) => {
    // The loan of an entry never changes, so the locked row names the right one
    const entry = await lockRepayment(entryId, member, client)
    const loan = await lockLoan(entry.loanId!, member, client)
    await checkIsThere(member, loan, input.accountId, client, 'repayment')
    const moved = sides(loan.direction, 'repayment', checkAccountId(input.accountId))
    const owners = await fromLedger(() => checkAccounts(member, moved, entry, client), 'repayment')
    const { total } = await repaymentsOf(loan.id, client)
    const row = repaymentRow(loan, input, loan.amount - (total - entry.amount))

    return entry.merge({ ...row, ...owners }).save()
  })
}

/**
 * Deletes a repayment, so that the loan owes it again. The result has
 * "attachments" loaded, so that their files can be removed once the transaction
 * is committed.
 */
export async function deleteRepayment(
  entryId: number,
  member: Member,
  options: WriteOptions = {}
): Promise<Transaction> {
  return inTransaction(options, async (client) => {
    const entry = await lockRepayment(entryId, member, client)
    const loan = await lockLoan(entry.loanId!, member, client)
    const { accounts } = await checkIsThere(member, loan, null, client, 'repayment')
    await fromLedger(() => checkCanChange(member, entry, accounts, client), 'repayment')
    await entry.load('attachments')
    await entry.delete()

    return entry
  })
}

/**
 * Deletes a repayment that the member sees, for whoever may change entries on its
 * account, although they never saw its loan: nobody can see that again, so there is no
 * other place to correct a balance that it changed ("onlyLostLoans"). For any other loan
 * it refuses like "deleteEntry". The loan goes with its last repayment.
 *
 * Throws a "LedgerError", as this is about an entry of the list. The result is that of
 * "deleteRepayment".
 */
export async function deleteLostRepayment(entryId: number, member: Member): Promise<Transaction> {
  return db
    .transaction(async (client) => {
      const entry = await lockRepayment(entryId, member, client)
      const loan = await lockLoan(entry.loanId!, member, client)
      const accounts = await lockAccounts(member, [entry.fromAccountId, entry.toAccountId], client)
      const lost = await onlyLostLoans(Loan.query({ client })).where('id', loan.id).first()
      await checkEntryIsThere(member, entry, client, { withoutLoan: lost !== null })
      await checkCanChange(member, entry, accounts, client)

      await entry.load('attachments')
      await entry.delete()
      const next = await Transaction.query({ client }).where('loanId', loan.id).first()
      if (!next) await loan.delete()

      return entry
    })
    .catch((error) => {
      if (!(error instanceof LoanError)) throw error
      // Deleted while this waited
      throw new LedgerError('entry', 'This entry no longer exists')
    })
}

/**
 * Every loan of the household that the member can see: those still open first, by
 * due date with undated ones last, then the settled ones. Newer loans first within
 * those.
 */
export async function listLoans(member: Member, options: ReadOptions = {}): Promise<LoanSummary[]> {
  const loans = await onlyVisibleLoans(withRepaid(options.client), member)
    .preload('creator', creatorOf(member))
    .orderBy('date', 'desc')
    .orderBy('id', 'desc')

  // The sort is stable, so loans that tie stay newest first
  return loans.map(toSummary).sort((a, b) => {
    if (a.settled !== b.settled) return a.settled ? 1 : -1
    if (a.settled) return 0

    return (a.loan.dueOn ?? '9999').localeCompare(b.loan.dueOn ?? '9999')
  })
}

/** How many open loans of the member nobody can see any more once they have left */
export async function countLoansLostWith(member: Member): Promise<number> {
  const loans = await onlyLoansLostWith(withRepaid(), member)

  return loans.map(toSummary).filter(({ settled }) => !settled).length
}

/**
 * One loan with all its entries, also those on accounts that the member cannot view,
 * or null if the household has no such loan or the member cannot see it
 */
export async function findLoan(member: Member, id: number): Promise<LoanDetails | null> {
  if (!isId(id)) return null
  const loan = await onlyVisibleLoans(withRepaid(), member)
    .preload('creator', creatorOf(member))
    .where({ id })
    .first()
  if (!loan) return null

  const entries = await entriesWithDetails(member).where('loanId', loan.id)

  return { ...toSummary(loan), entries, manage: await canManageLoan(member, loan) }
}

/**
 * What the member can do with a loan that "findLoan" gave them, going by which of its
 * entries they can change (see "changeableEntries"). One from before the app has no
 * opening entry, so changing it needs no right on an account.
 */
export function loanActions({ entries, manage }: LoanDetails, changeable: Set<number>) {
  const opening = entries.find((entry) => entry.loanPart === 'opening')
  const isOfFormer = (account: Account | null) => account !== null && isFormer(account.user)
  const change =
    manage &&
    !entries.some(({ fromAccount, toAccount }) => [fromAccount, toAccount].some(isOfFormer))

  return {
    /** Who it is with, when it is due, and the note */
    change,
    /** The amount, date, direction and account too, and the files of its opening entry */
    money: change && (!opening || changeable.has(opening.id)),
    /** Its repayments have to be deleted first in any case */
    delete: manage && entries.every((entry) => changeable.has(entry.id)),
    /** Who it is shared with, also when it cannot be changed any more */
    share: manage,
  }
}

/** What a repayment may be changed to: what is owed, with its own amount back */
export function repaymentRoom({ outstanding }: LoanSummary, repayment: Transaction) {
  return outstanding + repayment.amount
}

/** What the household is owed and owes, over the loans that the member can see */
export async function loanTotals(member: Member, options: ReadOptions = {}): Promise<LoanTotals> {
  const client = options.client ?? db.connection()
  const rows: { direction: LoanDirection; outstanding: number }[] = await onlyVisibleLoans(
    client.query().from('loans'),
    member
  )
    .select(
      'direction',
      client.raw(
        `sum(amount - coalesce((select sum(t.amount) from transactions t
            where t.loan_id = loans.id and t.loan_part = 'repayment'), 0)) as outstanding`
      )
    )
    .groupBy('direction')
  const of = (direction: LoanDirection) =>
    rows.find((row) => row.direction === direction)?.outstanding ?? 0

  return { owedToUs: of('lent'), owedByUs: of('borrowed') }
}

/** Checks what needs no database */
function toDetails(input: LoanInput) {
  const person = input.person.trim()
  const { direction, amount, date, dueOn } = input
  if (!person) throw new LoanError('person', 'Enter the name of the person')
  if (person.length > 100) {
    throw new LoanError('person', 'The name must be 100 characters or fewer')
  }
  if (direction !== 'lent' && direction !== 'borrowed') {
    throw new LoanError('direction', 'Choose lent or borrowed')
  }
  try {
    checkAmountAndDate(amount, date)
  } catch (error) {
    throw asLoanError(error)
  }
  if (dueOn !== null) {
    if (!isDate(dueOn)) throw new LoanError('dueOn', 'Enter a valid date')
    if (dueOn < date) {
      throw new LoanError('dueOn', 'The due date cannot be before the date of the loan')
    }
    if (dueOn > addDays(today(), MAX_DAYS_AHEAD)) {
      throw new LoanError('dueOn', 'This date is too far away')
    }
  }

  return { person, direction, amount, date, dueOn, note: input.note?.trim() || null }
}

/**
 * The account on the side the money moves: it leaves us when we lend and when
 * we pay back what we borrowed
 */
function sides(direction: LoanDirection, part: 'opening' | 'repayment', accountId: number) {
  const leaves = (direction === 'lent') === (part === 'opening')

  return {
    fromAccountId: leaves ? accountId : null,
    toAccountId: leaves ? null : accountId,
  }
}

function openingRow(loan: Loan, accountId: number | null) {
  return {
    type: 'loan' as const,
    loanId: loan.id,
    loanPart: 'opening' as const,
    amount: loan.amount,
    date: loan.date,
    note: loan.note,
    ...sides(loan.direction, 'opening', checkAccountId(accountId)),
  }
}

/** Whether a change of the loan is also one of the money that its opening entry moved */
function movesMoney(
  opening: Transaction,
  loan: Loan,
  { amount, date, direction }: Pick<LoanInput, 'amount' | 'date' | 'direction'>,
  accountId: number
) {
  return (
    amount !== loan.amount ||
    date !== loan.date ||
    direction !== loan.direction ||
    accountId !== accountInCharge(opening)
  )
}

/** Checks a repayment against its loan. "room" is what it may be at most. */
function repaymentRow(loan: Loan, input: RepaymentInput, room: number) {
  const { amount, date } = input
  if (room === 0) {
    throw new LoanError('amount', 'This loan is already repaid in full')
  }
  if (amount > room) {
    throw new LoanError('amount', `Only ${taka(room)} is still owed`)
  }
  if (date < loan.date) {
    throw new LoanError(
      'date',
      `The loan is from ${dateText(loan.date)}, so it cannot be repaid earlier`
    )
  }

  return {
    type: 'loan' as const,
    loanId: loan.id,
    loanPart: 'repayment' as const,
    amount,
    date,
    note: input.note?.trim() || null,
    ...sides(loan.direction, 'repayment', checkAccountId(input.accountId)),
  }
}

/** Without an account, the entry would have no side at all */
function checkAccountId(accountId: number | null): number {
  if (!isId(accountId)) throw new LoanError('accountId', 'Choose an account')

  return accountId
}

export const NO_LONGER_MEMBER = 'You are no longer in this household'
const CANNOT_MANAGE = 'You cannot change this loan. Whoever added it can let you manage it'

const GONE = {
  loan: 'This loan no longer exists',
  repayment: 'This repayment no longer exists',
}

/**
 * Refuses a loan that the member cannot see, or a repayment of it, like one that
 * does not exist. Call it with the loan locked and before anything else is said
 * about it. It first locks the accounts of all its entries, which decide that, with
 * the one that the change is about, so that the order is by id. Returns both.
 */
export async function checkIsThere(
  member: Member,
  loan: Loan,
  accountId: number | null,
  client: TransactionClientContract,
  whole: 'loan' | 'repayment' = 'loan'
) {
  const entries = await Transaction.query({ client }).where('loanId', loan.id).orderBy('id')
  const accounts = await lockAccounts(
    member,
    [accountId, ...entries.flatMap((entry) => [entry.fromAccountId, entry.toAccountId])],
    client
  )
  if (!(await canSeeLoan(member, loan, client))) throw new LoanError(whole, GONE[whole])

  return { entries, accounts }
}

/** Call it with the loan locked, and once the member may know of it ("checkIsThere") */
export async function checkCanManage(
  member: Member,
  loan: Loan,
  client: TransactionClientContract
) {
  if (!(await canManageLoan(member, loan, client))) throw new LoanError('loan', CANNOT_MANAGE)
}

/**
 * Refuses whoever has left the household while this waited. Whoever added a loan can
 * manage it without anything that ends with their membership, so nothing else would.
 * Call it with the loan and the accounts locked.
 */
async function checkIsMember(member: Member, client: TransactionClientContract) {
  const members = await lockMembers(member, [member.id], client)
  if (!members.has(member.id)) throw new LoanError('loan', NO_LONGER_MEMBER)
}

/** Call it with the accounts of the entries locked, and once the member may know of the loan */
async function checkNoFormer(
  member: Member,
  entries: Transaction[],
  client: TransactionClientContract
) {
  if (await hasFormerAccount(member, entries, client)) {
    throw new LoanError(
      'loan',
      'This loan cannot be changed or deleted, because an entry of it is on an account of someone who has left the household. It can still be repaid on other accounts'
    )
  }
}

async function lockOpening(
  loanId: number,
  { householdId }: HouseholdRef,
  client: TransactionClientContract
) {
  if (!isId(loanId)) return null

  return Transaction.query({ client })
    .where({ loanId, loanPart: 'opening', householdId })
    .forUpdate()
    .first()
}

async function lockRepayment(
  id: number,
  { householdId }: HouseholdRef,
  client: TransactionClientContract
) {
  const entry = isId(id)
    ? await Transaction.query({ client })
        .where({ id, loanPart: 'repayment', householdId })
        .forUpdate()
        .first()
    : null
  if (!entry) throw new LoanError('repayment', GONE.repayment)

  return entry
}

export async function lockLoan(
  id: number,
  { householdId }: HouseholdRef,
  client: TransactionClientContract
) {
  const loan = isId(id)
    ? await Loan.query({ client }).where({ id, householdId }).forUpdate().first()
    : null
  if (!loan) throw new LoanError('loan', GONE.loan)

  return loan
}

/** The total repaid and the date of the first repayment. Call it with the loan locked. */
export async function repaymentsOf(loanId: number, client: TransactionClientContract) {
  const [row] = await client
    .from('transactions')
    .where({ loan_id: loanId, loan_part: 'repayment' })
    .select(client.raw('coalesce(sum(amount), 0) as total'), client.raw('min(date) as first'))
  const { total, first }: { total: number; first: string | null } = row

  return { total, first }
}

/** Whoever added a loan can have left since */
const creatorOf = (household: HouseholdRef) => (creator: Parameters<typeof withFormer>[0]) =>
  void withFormer(creator, household)

/** In one query, so that the amount and the repayments belong together */
function withRepaid(client?: QueryClientContract) {
  const query = Loan.query({ client })

  return query.select('*').select(
    query.client.raw(
      `coalesce((select sum(amount) from transactions
          where loan_id = loans.id and loan_part = 'repayment'), 0) as repaid`
    )
  )
}

function toSummary(loan: Loan): LoanSummary {
  const repaid: number = loan.$extras.repaid
  const outstanding = loan.amount - repaid

  return { loan, repaid, outstanding, settled: outstanding === 0 }
}

const taka = (paisa: number) => `৳${formatTaka(paisa)}`

/**
 * The ledger's errors as this service's own. Both accounts are one field here, and
 * "whole" is what stands for the entry itself.
 */
function asLoanError(error: unknown, whole: 'loan' | 'repayment' = 'loan') {
  if (!(error instanceof LedgerError)) return error

  const { field, message } = error
  if (field === 'entry') return new LoanError(whole, message)

  return new LoanError(field === 'amount' || field === 'date' ? field : 'accountId', message)
}

async function fromLedger<T>(check: () => Promise<T>, whole?: 'loan' | 'repayment'): Promise<T> {
  try {
    return await check()
  } catch (error) {
    throw asLoanError(error, whole)
  }
}

function inTransaction<T>(
  { client }: WriteOptions,
  write: (client: TransactionClientContract) => Promise<T>
): Promise<T> {
  return client ? write(client) : db.transaction(write)
}
