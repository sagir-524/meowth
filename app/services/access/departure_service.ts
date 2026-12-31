import { type Conditions, ON_OWN_ACCOUNT } from '#services/access/access_sql'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import db from '@adonisjs/lucid/services/db'
import type { Member } from '#services/households/member'
import type Transaction from '#models/transaction'
import { memberIds } from '#services/households/household_member_service'

/**
 * What nobody can see any more once someone has left a household, and what goes with
 * a person who deletes their login. It follows from the rules of
 * "visibility_service.ts", so a change there is one here too.
 */

/**
 * Keeps the loans that nobody can ever see again: from before the app, added by somebody
 * whose login is gone, and shared with nobody. Whoever recorded an entry of it on their
 * own account still sees it, and if they have left, they may return. So it is lost only
 * once their login is gone too. Any other loan is still seen by the owner of an account
 * that it used, if that is a current member.
 */
export function onlyLostLoans<Query extends Conditions>(query: Query): Query {
  const builder = query as DatabaseQueryBuilderContract
  const gone = () => db.from('users').select('id').whereNotNull('deleted_at')
  builder
    .where('loans.predates_app', true)
    .whereIn('loans.created_by', gone())
    // A household always has a member, its owner
    .where('loans.shared_with_everyone', false)
    .whereNotExists(
      db.from('loan_shares as share').whereColumn('share.loan_id', 'loans.id').select('share.id')
    )
    .whereNotExists(
      db
        .from('transactions as used')
        .select('used.id')
        .whereColumn('used.loan_id', 'loans.id')
        .whereRaw(ON_OWN_ACCOUNT('used.created_by'))
        .whereNotIn('used.created_by', gone())
    )

  return query
}

/**
 * Which of these entries are repayments of such a loan that the member can delete
 * ("deleteLostRepayment"), as there is no loan to change them from. "changeable" is
 * from "changeableEntries".
 */
export async function lostRepayments(
  member: Member,
  entries: Pick<Transaction, 'id' | 'loanId' | 'loanPart'>[],
  changeable: Set<number>
): Promise<Set<number>> {
  const repayments = entries.filter(
    ({ id, loanPart }) => loanPart === 'repayment' && changeable.has(id)
  )
  if (repayments.length === 0) return new Set()

  const lost: { id: number }[] = await onlyLostLoans(db.from('loans'))
    .where('household_id', member.householdId)
    .whereIn('id', [...new Set(repayments.map(({ loanId }) => loanId!))])
    .select('id')
  const loans = new Set(lost.map(({ id }) => id))
  return new Set(repayments.filter(({ loanId }) => loans.has(loanId!)).map(({ id }) => id))
}

/** ":person" is who goes. The loan is shared with a current member other than them */
const SHARED_WITH_OTHERS = `exists (
  select 1 from household_members as staying
  where staying.household_id = loans.household_id
    and staying.left_at is null and staying.user_id <> :person
    and (loans.shared_with_everyone or exists (
      select 1 from loan_shares as share
      where share.loan_id = loans.id and share.user_id = staying.user_id
    ))
)`

/**
 * Keeps the loans that the member added and that nobody else in the household will see
 * once they have left. The rules are those above, without them: a loan is then seen by
 * those it is shared with, and by those who can view an account of it, and that is at
 * least the owner, if they stay. One from before the app is seen by an owner only if they
 * recorded that entry themselves.
 */
export function onlyLoansLostWith<Query extends Conditions>(query: Query, member: Member): Query {
  const builder = query as DatabaseQueryBuilderContract
  const staying = db
    .from('accounts')
    .select('id')
    .whereIn('user_id', memberIds(member))
    .whereNot('user_id', member.id)
  builder
    .where({ 'loans.household_id': member.householdId, 'loans.created_by': member.id })
    .whereRaw(`not ${SHARED_WITH_OTHERS}`, { person: member.id })
    .whereNotExists(
      db
        .from('transactions as used')
        .select('used.id')
        .whereColumn('used.loan_id', 'loans.id')
        .where((either) =>
          either.whereIn('used.from_account_id', staying).orWhereIn('used.to_account_id', staying)
        )
        .whereRaw(`(not loans.predates_app or ${ON_OWN_ACCOUNT('used.created_by')})`)
    )

  return query
}

/** ":person" is who goes. A current member other than them recorded the row */
const RECORDED_BY_OTHERS = (table: 'transactions' | 'loans' | 'used') => `exists (
  select 1 from household_members as staying
  where staying.household_id = ${table}.household_id and staying.user_id = ${table}.created_by
    and staying.left_at is null and staying.user_id <> :person
)`

/**
 * It is about this person, or about one who has deleted their login before. Nothing is
 * kept for those, or what was between two of them would stay when both are gone.
 */
const IS_GONE = (column: string) => `(${column} = :person or exists (
  select 1 from users as gone where gone.id = ${column} and gone.deleted_at is not null
))`

/** No account of anybody else, a former member included, is on either side */
const ONLY_ON_THEIRS = (table: string) =>
  `(${['from', 'to']
    .map((side) => `${table}.${side}_owner_id`)
    .map((owner) => `(${owner} is null or ${IS_GONE(owner)})`)
    .join(' and ')})`

/**
 * A loan goes or stays with all its entries, or what is still owed would change for
 * whoever keeps it. It stays for those it is shared with, and whoever recorded one of its
 * entries still sees that. One from before the app has no entry that says whose it is, so
 * it only goes with whoever added it.
 */
const LOAN_GOES = `(
  not ${RECORDED_BY_OTHERS('loans')}
  and not ${SHARED_WITH_OTHERS}
  and (not loans.predates_app or ${IS_GONE('loans.created_by')})
  and not exists (
    select 1 from transactions as used
    where used.loan_id = loans.id
      and (not ${ONLY_ON_THEIRS('used')} or ${RECORDED_BY_OTHERS('used')})
  )
)`

/**
 * Keeps the entries that are only the business of a person who deletes their login, in
 * households where others stay: no other current member can see them, and they touch no
 * account but this person's, or of somebody whose login is gone too. The rules are those
 * above, as if they had left already: an expense is seen by everyone, the rest by whoever
 * recorded it, a loan also by those it is shared with, and nobody can view an account of
 * somebody who has left. So it is the same before and after they leave.
 */
export function onlyEntriesGoingWith<Query extends Conditions>(
  query: Query,
  { id: person }: Pick<Member, 'id'>,
  householdIds: number[]
): Query {
  const builder = query as DatabaseQueryBuilderContract
  builder.whereIn('transactions.household_id', householdIds).whereRaw(
    `${ONLY_ON_THEIRS('transactions')} and case transactions.type
        when 'expense' then false
        when 'loan' then exists (
          select 1 from loans where loans.id = transactions.loan_id and ${LOAN_GOES}
        )
        else not ${RECORDED_BY_OTHERS('transactions')}
      end`,
    { person }
  )

  return query
}

/** The same for loans, also those without any entry */
export function onlyLoansGoingWith<Query extends Conditions>(
  query: Query,
  { id: person }: Pick<Member, 'id'>,
  householdIds: number[]
): Query {
  const builder = query as DatabaseQueryBuilderContract
  builder.whereIn('loans.household_id', householdIds).whereRaw(LOAN_GOES, { person })

  return query
}
