import { type Conditions, IS_MEMBER, ON_OWN_ACCOUNT, allowed } from '#services/access/access_sql'
import type { Member } from '#services/members/member'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import { viewableAccountIds, canViewAny, accountsOf } from '#services/access/account_access_service'
import db from '@adonisjs/lucid/services/db'
import type Loan from '#models/loan'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { memberIds } from '#services/members/household_member_service'
import Transaction from '#models/transaction'
import LoanShare from '#models/loan_share'

/**
 * Which entries and loans someone sees. One that they cannot see does not exist for
 * them, whatever else they may do with its account. Each of those rules is here twice:
 * as a condition for lists ("onlyVisibleEntries", "onlyVisibleLoans") and for one row
 * that is there already ("canSeeEntry", "canSeeLoan"). A test compares the two.
 *
 * A loan can also be shared, with members by name or with everyone, which has nothing to
 * do with the rights on an account. "canManageLoan" says who may change one.
 */

/** Keeps the entries of a query on "transactions" that "canSeeEntry" allows */
export function onlyVisibleEntries<Query extends Conditions>(query: Query, member: Member): Query {
  // Both builders take these calls, but their types do not combine
  const builder = query as DatabaseQueryBuilderContract
  builder
    .where('transactions.household_id', member.householdId)
    .where((visible) =>
      visible
        .where('transactions.type', 'expense')
        .orWhere('transactions.created_by', member.id)
        .orWhereIn('transactions.from_account_id', viewableAccountIds(member))
        .orWhereIn('transactions.to_account_id', viewableAccountIds(member))
    )

  return query
}

/**
 * Whether a person sees a row of "loans", the one place that says so in SQL. "person" is
 * ":person", for a value, or a column of a query around it. They see a loan
 *
 * - that they added
 * - that is shared with everyone, while they are a member
 * - that is shared with them by name. PostgreSQL removes that row when they leave.
 * - that used an account they can view in its household, by the rule of "reachable"
 *
 * One from before the app was never shown to those who can view an account, as nothing
 * says that it is their business. But whoever recorded an entry of it on their own
 * account keeps sight of it, or they could not correct their own balance once it is no
 * longer shared with them.
 */
const SEES_LOAN = (person: string) => `(
  loans.created_by = ${person}
  or (loans.shared_with_everyone and ${IS_MEMBER(person)})
  or exists (
    select 1 from loan_shares as share
    where share.loan_id = loans.id and share.user_id = ${person}
  )
  or (loans.predates_app and exists (
    select 1 from transactions as used
    where used.loan_id = loans.id
      and used.created_by = ${person} and ${ON_OWN_ACCOUNT(person)}
  ))
  or (not loans.predates_app and ${IS_MEMBER(person)} and exists (
    select 1 from transactions as used
    join accounts on accounts.id in (used.from_account_id, used.to_account_id)
    left join account_permissions as given
      on given.account_id = accounts.id and given.household_id = loans.household_id
        and given.user_id = ${person}
    where used.loan_id = loans.id
      and ${IS_MEMBER('accounts.user_id')} and ${allowed('view', person)}
  ))
)`

/** Keeps the loans of a query on "loans" that "canSeeLoan" allows */
export function onlyVisibleLoans<Query extends Conditions>(query: Query, member: Member): Query {
  const builder = query as DatabaseQueryBuilderContract
  builder
    .where('loans.household_id', member.householdId)
    .whereRaw(SEES_LOAN(':person'), { person: member.id })

  return query
}

/**
 * The ids of the loans that a person sees, in any household. Takes the column of the
 * query around it that has the person. To ask about one loan, add that and use it with
 * "whereExists", which does not go through all loans for each row:
 *
 *   loansVisibleTo('recipients.user_id').whereColumn('loans.id', 'alerts.loan_id')
 *
 * Whoever added a loan sees it here also after they have left its household, so ask for
 * their membership too.
 */
export function loansVisibleTo(userColumn: string) {
  return db.from('loans').select('loans.id').whereRaw(SEES_LOAN(userColumn))
}

/** The ids of the current members who see a loan, in order */
export async function viewersOfLoan(
  { id, householdId }: Pick<Loan, 'id' | 'householdId'>,
  client: QueryClientContract
): Promise<number[]> {
  const viewers: { id: number }[] = await client
    .from('users')
    .whereIn('users.id', memberIds({ householdId }))
    .whereExists(loansVisibleTo('users.id').where('loans.id', id))
    .orderBy('users.id')
    .select('users.id')
  return viewers.map((viewer) => viewer.id)
}

/**
 * Whether the member may see an entry of the household with its amount: every
 * expense, what they recorded, and what is on an account they can view
 */
export async function canSeeEntry(
  member: Member,
  entry: Pick<Transaction, 'type' | 'createdBy' | 'fromAccountId' | 'toAccountId'>,
  client?: QueryClientContract
): Promise<boolean> {
  if (entry.type === 'expense' || entry.createdBy === member.id) return true

  return canViewAny(member, [entry.fromAccountId, entry.toAccountId], client)
}

/**
 * Whether the member may see a loan of the household with its amounts. The rule is that
 * of "SEES_LOAN", which says it for lists.
 */
export async function canSeeLoan(
  member: Member,
  loan: Pick<Loan, 'id' | 'householdId' | 'createdBy' | 'predatesApp' | 'sharedWithEveryone'>,
  client?: QueryClientContract
): Promise<boolean> {
  if (loan.householdId !== member.householdId) return false
  if (loan.createdBy === member.id) return true
  if (loan.sharedWithEveryone) {
    const present = memberIds(member).where('user_id', member.id)
    if (await (client ?? db).from('users').whereIn('id', present).select('id').first()) return true
  }
  if (await shareOf(member, loan, client)) return true

  const entries = await Transaction.query({ client }).where('loanId', loan.id)
  if (loan.predatesApp) {
    return entries.some((entry) => entry.createdBy === member.id && isOnAccountOf(member, entry))
  }
  return canViewAny(member, entries.flatMap(accountsOf), client)
}

/**
 * Whether the member may change a loan of the household and who it is shared with:
 * whoever added it, those it is shared with for that, and the owner of the account it was
 * made from, who must be able to correct their own balance. Its amount, date, direction
 * and account are also those of an entry, so for these they need "spend" as well, and so
 * they do for deleting it.
 *
 * This is for whoever has read the loan's shares and its opening entry already. Leaving
 * one out never gives a right.
 */
export function managesLoan(
  member: Member,
  loan: Pick<Loan, 'createdBy'>,
  {
    shares = [],
    opening,
  }: {
    shares?: Pick<LoanShare, 'userId' | 'canManage'>[]
    opening?: Pick<Transaction, 'fromOwnerId' | 'toOwnerId'> | null
  }
): boolean {
  return (
    loan.createdBy === member.id ||
    shares.some(({ userId, canManage }) => userId === member.id && canManage) ||
    (!!opening && isOnAccountOf(member, opening))
  )
}

/**
 * The same for a write, which reads what it needs.
 *
 * Ask it with the loan locked, which "setSharing" locks too, and only once they may know
 * of the loan ("canSeeLoan").
 */
export async function canManageLoan(
  member: Member,
  loan: Pick<Loan, 'id' | 'createdBy'>,
  client?: QueryClientContract
): Promise<boolean> {
  if (managesLoan(member, loan, {})) return true
  const share = await shareOf(member, loan, client)
  if (share && managesLoan(member, loan, { shares: [share] })) return true

  const opening = await Transaction.query({ client })
    .where({ loanId: loan.id, loanPart: 'opening' })
    .first()
  return managesLoan(member, loan, { opening })
}

const shareOf = (member: Member, { id }: Pick<Loan, 'id'>, client?: QueryClientContract) =>
  LoanShare.query({ client }).where({ loanId: id, userId: member.id }).first()

const isOnAccountOf = (
  { id }: Member,
  { fromOwnerId, toOwnerId }: Pick<Transaction, 'fromOwnerId' | 'toOwnerId'>
) => fromOwnerId === id || toOwnerId === id
