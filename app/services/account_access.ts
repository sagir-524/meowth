import Account from '#models/account'
import AccountPermission from '#models/account_permission'
import LoanShare from '#models/loan_share'
import db from '@adonisjs/lucid/services/db'
import { isMember, memberIds } from '#services/household_members'
import type Loan from '#models/loan'
import Transaction from '#models/transaction'
import type { Member } from '#services/households'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'

/**
 * Who may do what with an account. The only place that decides. The owner may do
 * everything. Another member of the household may do what the owner gave them in
 * that household, and nothing without that. A right counts only in the household
 * it was given in, which has to be the open one.
 *
 * - "view": see its balance, and its income, transfers and loan entries
 * - "spend": record expenses and income on it, and move money out of it
 * - "manage": change, archive and restore it
 *
 * Only the owner deletes an account and changes who may do what.
 *
 * An entry or a loan that someone cannot see does not exist for them, whatever
 * else they may do with its account. Each of those rules is here twice: as a
 * condition for lists ("onlyVisibleEntries", "onlyVisibleLoans") and for one row
 * that is there already ("canSeeEntry", "canSeeLoan"). A test compares the two.
 *
 * A loan can also be shared, with members by name or with everyone, which has nothing to
 * do with the rights on an account. "canManageLoan" says who may change one.
 *
 * Locking: a write locks the account first and asks here after that, in a query
 * of its own, which sees what the lock waited for. "setAccess" locks the account
 * "for update", so it waits for writes that are being saved, and later ones wait
 * for it. A right that was taken away before that lock no longer counts.
 */

export type Rights = {
  view: boolean
  spend: boolean
  manage: boolean
}

export type Access = Rights & { owner: boolean }

export type AccessField = 'account' | 'person'

/** Thrown for input that breaks a business rule. The message can be shown to people. */
export class AccessError extends Error {
  name = 'AccessError'

  constructor(
    readonly field: AccessField,
    message: string
  ) {
    super(message)
  }
}

const MAX_ID = 2_147_483_647
const isId = (id: unknown): id is number =>
  Number.isInteger(id) && Number(id) > 0 && Number(id) <= MAX_ID

/**
 * What the member may do with each of these accounts. One that no member of the
 * household owns is not in the result, so ask with "?.", which gives no right.
 */
export async function accessTo(
  member: Member,
  accountIds: (number | null | undefined)[],
  client?: QueryClientContract
): Promise<Map<number, Access>> {
  const rows: (Access & { id: number })[] = await reachable(member, client)
    .whereIn('accounts.id', accountIds.filter(isId))
    .select('accounts.id')
    .select(db.raw('accounts.user_id = ? as owner', [member.id]))
    .select(db.raw(`${allowed('view')} as view`, [member.id]))
    .select(db.raw(`${allowed('spend')} as spend`, [member.id]))
    .select(db.raw(`${allowed('manage')} as manage`, [member.id]))

  return new Map(rows.map(({ id, ...access }) => [id, access]))
}

/** What one member was given on an account */
export type GivenAccess = Rights & { userId: number }

/**
 * Who was given what, in the open household, on the accounts that the member
 * owns. Only the owner may know this, so those of others are not in the result.
 */
export async function givenAccess({
  id,
  householdId,
}: Member): Promise<Map<number, GivenAccess[]>> {
  const rows = await AccountPermission.query().where({ ownerId: id, householdId }).orderBy('userId')
  const given = rows.map((row) => ({
    accountId: row.accountId,
    userId: row.userId,
    view: row.canView,
    spend: row.canSpend,
    manage: row.canManage,
  }))

  return new Map(
    [...Map.groupBy(given, (row) => row.accountId)].map(([accountId, ofAccount]) => [
      accountId,
      ofAccount.map(({ accountId: _, ...access }) => access),
    ])
  )
}

/**
 * The accounts of the household's members, each with "canSpend", for the choices
 * of a form. The caller selects its own columns of "accounts".
 */
export function accountsToChoose(member: Member) {
  return reachable(member).select(db.raw(`${allowed('spend')} as "canSpend"`, [member.id]))
}

/**
 * Which of these entries the member can change and delete ("refusalToChange"), for the
 * screens, in one query for all of them. The services ask again when something is
 * written.
 */
export async function changeableEntries(
  member: Member,
  entries: Pick<Transaction, 'id' | 'fromAccountId' | 'toAccountId'>[]
): Promise<Set<number>> {
  const access = await accessTo(member, entries.flatMap(accountsOf))
  const changeable = entries.filter((entry) => refusal(entry, access) === null)

  return new Set(changeable.map((entry) => entry.id))
}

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

/**
 * The ids of the accounts whose balance the member may see, archived ones too,
 * for "whereIn" in the query of a list
 */
export function viewableAccountIds(member: Member) {
  return reachable(member).select('accounts.id').whereRaw(allowed('view'), [member.id])
}

/**
 * Whether the household has accounts whose balance the member cannot see, archived
 * ones too, so that figures about "their" accounts are not about all of them. Those of
 * former members count once an expense was paid from one, which everybody sees. Their
 * income does not, as nobody may know of that.
 */
export async function hasHiddenAccounts(member: Member): Promise<boolean> {
  const hidden = await reachable(member)
    .select('accounts.id')
    .whereRaw(`not ${allowed('view')}`, [member.id])
    .first()
  if (hidden) return true

  const paidByFormer = await db
    .from('transactions')
    .select('id')
    .where({ household_id: member.householdId, type: 'expense' })
    .whereNotIn('from_owner_id', memberIds(member))
    .first()
  return paidByFormer !== null
}

/**
 * The ids of the accounts whose balance a person may see in any household, for
 * "whereIn". Takes the column of the query around it that has the person. Only for
 * the reminders of a card, which belong to no household.
 */
export function viewableAnywhere(userColumn: string) {
  return db
    .from('accounts')
    .select('accounts.id')
    .whereColumn('accounts.user_id', userColumn)
    .orWhereIn(
      'accounts.id',
      db
        .from('account_permissions')
        .select('account_id')
        .whereColumn('account_permissions.user_id', userColumn)
        .where('can_view', true)
    )
}

/** Everyone to whom "viewableAnywhere" gives this account, each once, the owner first */
export async function viewersOf(
  { id, userId }: Pick<Account, 'id' | 'userId'>,
  client: QueryClientContract
): Promise<number[]> {
  // Of current members only: PostgreSQL removes these rows when either of the two leaves
  // the household ("household_members_leave"), and refuses new ones after that
  const given = await AccountPermission.query({ client })
    .where({ accountId: id, canView: true })
    .orderBy('userId')

  return [...new Set([userId, ...given.map((row) => row.userId)])]
}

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

/** A current member of the household of the loan */
const IS_MEMBER = (person: string) => `exists (
  select 1 from household_members as present
  where present.household_id = loans.household_id and present.user_id = ${person}
    and present.left_at is null
)`

/** The entry "used" is on an account of this person. It has only one. */
const ON_OWN_ACCOUNT = (person: string) => `${person} in (used.from_owner_id, used.to_owner_id)`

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

/** A query of either kind, or the one a relation is loaded or searched with */
type Conditions = DatabaseQueryBuilderContract | ModelQueryBuilderContract<any>

/**
 * The account that a person needs "spend" on to write an entry: the one the money
 * leaves, or the one it arrives in if it leaves none, as with income. So a transfer
 * can go to any account of a member. A loan entry has only one account.
 */
export function accountInCharge({
  fromAccountId,
  toAccountId,
}: Pick<Transaction, 'fromAccountId' | 'toAccountId'>) {
  return fromAccountId ?? toAccountId
}

const accountsOf = ({ fromAccountId, toAccountId }: Sides) => [fromAccountId, toAccountId]

type Sides = Pick<Transaction, 'fromAccountId' | 'toAccountId'>

/**
 * Why the member cannot change or delete an entry of the household, or its files. It
 * needs "spend" on the account in charge. And if an account on either side is that of
 * someone who has left, nobody in the household can, as that would change a balance
 * that is no longer its business.
 */
export type ChangeRefusal = 'former' | 'spend'

/** Whether one of these entries is on an account of a former member, on either side */
export async function hasFormerAccount(
  member: Member,
  entries: Sides[],
  client: QueryClientContract
): Promise<boolean> {
  const access = await accessTo(member, entries.flatMap(accountsOf), client)
  return entries.some((entry) => refusal(entry, access) === 'former')
}

/** Ask it with the accounts of the entry locked. Null means that they can. */
export async function refusalToChange(
  member: Member,
  entry: Sides,
  client: QueryClientContract
): Promise<ChangeRefusal | null> {
  return refusal(entry, await accessTo(member, accountsOf(entry), client))
}

/** "access" has every account of a current member, and only those */
function refusal(entry: Sides, access: Map<number, Access>): ChangeRefusal | null {
  if (accountsOf(entry).some((id) => id !== null && !access.has(id))) return 'former'

  return access.get(accountInCharge(entry)!)?.spend ? null : 'spend'
}

/** For an account that was chosen without "spend" on it. Names what its owner can allow. */
export const cannotSpend = ({ name }: Pick<Account, 'name'>) =>
  `You cannot add expenses to "${name}". Its owner can allow it`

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
 * Ask it with the loan locked, which "setSharing" locks too, and only once they may know
 * of the loan ("canSeeLoan").
 */
export async function canManageLoan(
  member: Member,
  loan: Pick<Loan, 'id' | 'createdBy'>,
  client?: QueryClientContract
): Promise<boolean> {
  if (loan.createdBy === member.id) return true
  const share = await shareOf(member, loan, client)
  if (share?.canManage) return true

  const opening = await Transaction.query({ client })
    .where({ loanId: loan.id, loanPart: 'opening' })
    .first()
  return opening !== null && isOnAccountOf(member, opening)
}

const shareOf = (member: Member, { id }: Pick<Loan, 'id'>, client?: QueryClientContract) =>
  LoanShare.query({ client }).where({ loanId: id, userId: member.id }).first()

const isOnAccountOf = (
  { id }: Member,
  { fromOwnerId, toOwnerId }: Pick<Transaction, 'fromOwnerId' | 'toOwnerId'>
) => fromOwnerId === id || toOwnerId === id

/**
 * Says what another member of the open household may do with an account there.
 * Only its owner can. It replaces what was given before, and nothing allowed
 * takes all of it away.
 */
export async function setAccess(
  accountId: number,
  userId: number,
  { view, spend, manage }: Rights,
  member: Member,
  { client }: { client?: TransactionClientContract } = {}
): Promise<void> {
  const { householdId } = member
  const write = async (trx: TransactionClientContract) => {
    // One of another household is a "row not found" error, shown as a 404
    const account = await Account.query({ client: trx })
      .where('id', isId(accountId) ? accountId : 0)
      .whereIn('userId', memberIds(member))
      .forUpdate()
      .firstOrFail()
    if (account.userId !== member.id) {
      throw new AccessError('account', `Only its owner can change who may use "${account.name}"`)
    }
    if (userId === member.id) {
      throw new AccessError('person', 'You can do everything with your own account')
    }
    // Asked again, as they may have left while this waited for the account
    if (!(await isMember(member, member.id, trx))) {
      throw new AccessError('account', 'You are no longer in this household')
    }
    if (!isId(userId) || !(await isMember(member, userId, trx))) {
      throw new AccessError('person', 'This person is not in this household')
    }

    const key = { accountId: account.id, householdId, userId }
    if (!view && !spend && !manage) {
      await AccountPermission.query({ client: trx }).where(key).delete()
      return
    }
    await AccountPermission.updateOrCreate(
      key,
      { ownerId: account.userId, canView: view, canSpend: spend, canManage: manage },
      { client: trx }
    )
  }

  await (client ? write(client) : db.transaction(write))
}

/**
 * "setAccess" for several members at once, all or none. In the order of their ids,
 * so that two of these cannot block each other.
 */
export async function setAccessOfAll(
  accountId: number,
  people: GivenAccess[],
  member: Member
): Promise<void> {
  await db.transaction(async (client) => {
    for (const { userId, ...rights } of people.toSorted((a, b) => a.userId - b.userId)) {
      await setAccess(accountId, userId, rights, member, { client })
    }
  })
}

/**
 * The accounts of the household's current members, with what the member was given on
 * each. None at all for someone who has left since "Member" was made for them.
 */
function reachable({ id, householdId }: Member, client?: QueryClientContract) {
  return (client ?? db)
    .from('accounts')
    .whereIn('accounts.user_id', memberIds({ householdId }))
    .whereExists(memberIds({ householdId }).where('user_id', id))
    .leftJoin('account_permissions as given', (join) =>
      join
        .on('given.account_id', 'accounts.id')
        .andOnVal('given.household_id', householdId)
        .andOnVal('given.user_id', id)
    )
}

/** The rule itself, for "reachable" and "SEES_LOAN". It takes the id of the member. */
function allowed(right: keyof Rights, person = '?') {
  return `(accounts.user_id = ${person} or coalesce(given.can_${right}, false))`
}

async function canViewAny(
  member: Member,
  accountIds: (number | null)[],
  client?: QueryClientContract
) {
  const access = await accessTo(member, accountIds, client)

  return [...access.values()].some(({ view }) => view)
}
