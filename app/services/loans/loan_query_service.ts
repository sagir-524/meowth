import Loan from '#models/loan'
import LoanShare from '#models/loan_share'
import type Transaction from '#models/transaction'
import type { Member, HouseholdRef } from '#services/members/member'
import type { ReadOptions } from '#utils/in_transaction'
import { managesLoan, onlyVisibleLoans } from '#services/access/visibility_service'
import { onlyLoansLostWith } from '#services/access/departure_service'
import { isId } from '#utils/ids'
import { entriesOfLoan } from '#services/ledger/entry_query_service'
import type Account from '#models/account'
import { isFormer, withFormer } from '#services/members/household_member_service'
import db from '@adonisjs/lucid/services/db'
import type { LoanDirection } from '#services/loans/loan_service'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * Reads the loans that a member can see, with what is repaid and still owed. The
 * changes are in "loan_service.ts".
 */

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
  /** Whether the member may manage it, for "loanActions" and "sharingOf" */
  manage: boolean
  /** Never for the screen: "sharingOf" says who may know of them */
  shares: LoanShare[]
}

export type LoanTotals = {
  /** Paisa outstanding on money lent */
  owedToUs: number
  /** Paisa outstanding on money borrowed */
  owedByUs: number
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
  const loan = await onlyVisibleLoans(withRepaid(), member).where({ id }).first()
  if (!loan) return null

  const entries = await entriesOfLoan(member, loan)
  const shares = await LoanShare.query().where('loanId', id).orderBy('userId')
  const opening = openingOf(entries)

  // Mostly they also added an entry of it, which has them already
  const added = entries.find(({ createdBy }) => createdBy === loan.createdBy)
  if (added) loan.$setRelated('creator', added.creator)
  else await loan.load('creator', creatorOf(member))

  return {
    ...toSummary(loan),
    ...{ entries, shares, manage: managesLoan(member, loan, { shares, opening }) },
  }
}

/**
 * What the member can do with a loan that "findLoan" gave them, going by which of its
 * entries they can change (see "changeableEntries"). One from before the app has no
 * opening entry, so changing it needs no right on an account.
 */
export function loanActions({ entries, manage }: LoanDetails, changeable: Set<number>) {
  const opening = openingOf(entries)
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

/** One from before the app has none */
const openingOf = (entries: Transaction[]) => entries.find(({ loanPart }) => loanPart === 'opening')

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
