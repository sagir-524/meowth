import type { Member, HouseholdRef } from '#services/households/member'
import Loan from '#models/loan'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Transaction from '#models/transaction'
import { lockAccounts } from '#services/ledger/entry_rules'
import { hasFormerAccount } from '#services/access/account_access_service'
import { canSeeLoan, canManageLoan } from '#services/access/visibility_service'
import LoanException from '#exceptions/loan_exception'
import { lockMembers } from '#services/households/household_member_service'
import { isId } from '#utils/ids'
import LedgerException from '#exceptions/ledger_exception'

/**
 * The locks and checks of every change of a loan, only for the services of this folder.
 * "loan_service.ts" says in which order they are taken.
 */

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
export async function checkLoanIsThere(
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
  if (!(await canSeeLoan(member, loan, client))) throw new LoanException(whole, GONE[whole])

  return { entries, accounts }
}

/** Call it with the loan locked, and once the member may know of it ("checkLoanIsThere") */
export async function checkCanManage(
  member: Member,
  loan: Loan,
  client: TransactionClientContract
) {
  if (!(await canManageLoan(member, loan, client))) throw new LoanException('loan', CANNOT_MANAGE)
}

/**
 * Refuses whoever has left the household while this waited. Whoever added a loan can
 * manage it without anything that ends with their membership, so nothing else would.
 * Call it with the loan and the accounts locked.
 */
export async function checkIsMember(member: Member, client: TransactionClientContract) {
  const members = await lockMembers(member, [member.id], client)
  if (!members.has(member.id)) throw new LoanException('loan', NO_LONGER_MEMBER)
}

/** Call it with the accounts of the entries locked, and once the member may know of the loan */
export async function checkNoFormer(
  member: Member,
  entries: Transaction[],
  client: TransactionClientContract
) {
  if (await hasFormerAccount(member, entries, client)) {
    throw new LoanException(
      'loan',
      'This loan cannot be changed or deleted, because an entry of it is on an account of someone who has left the household. It can still be repaid on other accounts'
    )
  }
}

export async function lockOpening(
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

export async function lockRepayment(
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
  if (!entry) throw new LoanException('repayment', GONE.repayment)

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
  if (!loan) throw new LoanException('loan', GONE.loan)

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

/**
 * The ledger's errors as this service's own. Both accounts are one field here, and
 * "whole" is what stands for the entry itself.
 */
export function asLoanError(error: unknown, whole: 'loan' | 'repayment' = 'loan') {
  if (!(error instanceof LedgerException)) return error

  const { field, message } = error
  if (field === 'entry') return new LoanException(whole, message)

  return new LoanException(field === 'amount' || field === 'date' ? field : 'accountId', message)
}

export async function fromLedger<T>(
  check: () => Promise<T>,
  whole?: 'loan' | 'repayment'
): Promise<T> {
  try {
    return await check()
  } catch (error) {
    throw asLoanError(error, whole)
  }
}
