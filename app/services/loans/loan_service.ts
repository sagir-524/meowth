import Loan from '#models/loan'
import Transaction from '#models/transaction'
import type { Member } from '#services/households/member'
import { type WriteOptions, inTransaction } from '#utils/in_transaction'
import {
  fromLedger,
  lockOpening,
  lockLoan,
  checkLoanIsThere,
  checkCanManage,
  checkNoFormer,
  checkIsMember,
  repaymentsOf,
  lockRepayment,
  asLoanError,
} from '#services/loans/loan_rules'
import {
  checkAccounts,
  checkCanChange,
  checkAmountAndDate,
  lockAccounts,
  checkEntryIsThere,
} from '#services/ledger/entry_rules'
import LoanException from '#exceptions/loan_exception'
import { formatWithSign } from '#utils/money'
import { dateText, isDate, addDays, today } from '#utils/dates'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { retryDeadlocks } from '#utils/deadlocks'
import db from '@adonisjs/lucid/services/db'
import { accountInCharge } from '#services/access/account_access_service'
import { onlyLostLoans } from '#services/access/departure_service'
import LedgerException from '#exceptions/ledger_exception'
import { isId } from '#utils/ids'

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
 * (see app/services/ledger/ledger_service.ts). A new repayment has no entry yet and starts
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
 * Who sees it: whoever added it, those it is shared with ("loan_sharing_service.ts") and,
 * unless it predates the app, those who can view an account that one of its entries is
 * on ("canSeeLoan"). They see all of it. For anyone else it does not exist: it is in no
 * list or total, and every write refuses it like one that is gone, before anything that
 * would tell an amount ("checkLoanIsThere").
 *
 * Households: a loan belongs to the household it was made in, for good, with all
 * its entries. One of another household does not exist here. Every query says so
 * itself, so that no such row is locked either.
 */

export type LoanDirection = Loan['direction']

/** A typing mistake in the year of a due date */
const MAX_DAYS_AHEAD = 10 * 366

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
    const { entries } = await checkLoanIsThere(member, loan, input.accountId, client)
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
      throw new LoanException(
        'direction',
        'There are repayments, so lent and borrowed cannot be swapped'
      )
    }
    if (details.amount < total) {
      throw new LoanException(
        'amount',
        `${formatWithSign(total)} has been repaid already, so the amount cannot be less`
      )
    }
    if (first !== null && details.date > first) {
      throw new LoanException(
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
    const { entries, accounts } = await checkLoanIsThere(member, loan, null, client)
    await checkCanManage(member, loan, client)
    await checkNoFormer(member, entries, client)
    for (const entry of entries) {
      await fromLedger(() => checkCanChange(member, entry, accounts, client), 'loan')
    }
    // One from before the app has no entry that would tell that they have just left
    await checkIsMember(member, client)

    const { total } = await repaymentsOf(loan.id, client)
    if (total > 0) {
      throw new LoanException('loan', 'Delete the repayments first')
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
    await checkLoanIsThere(member, loan, input.accountId, client)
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
    await checkLoanIsThere(member, loan, input.accountId, client, 'repayment')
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
    const { accounts } = await checkLoanIsThere(member, loan, null, client, 'repayment')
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
 * Throws a "LedgerException", as this is about an entry of the list. The result is that of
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
      if (!(error instanceof LoanException)) throw error
      // Deleted while this waited
      throw new LedgerException('entry', 'This entry no longer exists')
    })
}

/** Checks what needs no database */
function toDetails(input: LoanInput) {
  const person = input.person.trim()
  const { direction, amount, date, dueOn } = input
  if (!person) throw new LoanException('person', 'Enter the name of the person')
  if (person.length > 100) {
    throw new LoanException('person', 'The name must be 100 characters or fewer')
  }
  if (direction !== 'lent' && direction !== 'borrowed') {
    throw new LoanException('direction', 'Choose lent or borrowed')
  }
  try {
    checkAmountAndDate(amount, date)
  } catch (error) {
    throw asLoanError(error)
  }
  if (dueOn !== null) {
    if (!isDate(dueOn)) throw new LoanException('dueOn', 'Enter a valid date')
    if (dueOn < date) {
      throw new LoanException('dueOn', 'The due date cannot be before the date of the loan')
    }
    if (dueOn > addDays(today(), MAX_DAYS_AHEAD)) {
      throw new LoanException('dueOn', 'This date is too far away')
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
    throw new LoanException('amount', 'This loan is already repaid in full')
  }
  if (amount > room) {
    throw new LoanException('amount', `Only ${formatWithSign(room)} is still owed`)
  }
  if (date < loan.date) {
    throw new LoanException(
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
  if (!isId(accountId)) throw new LoanException('accountId', 'Choose an account')

  return accountId
}
