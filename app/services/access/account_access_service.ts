import type { Member } from '#services/members/member'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { reachable, allowed, KNOWN } from '#services/access/access_sql'
import { isId } from '#utils/ids'
import db from '@adonisjs/lucid/services/db'
import AccountPermission from '#models/account_permission'
import type Transaction from '#models/transaction'
import { formerMemberIds } from '#services/members/household_member_service'
import Account from '#models/account'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'

/**
 * Who may do what with an account. Only this folder decides. The owner may do
 * everything. Another member of the household may do what the owner gave them in
 * that household, and nothing without that. A right counts only in the household
 * it was given in, which has to be the open one.
 *
 * - "view": see its balance, and its income, transfers and loan entries
 * - "spend": record expenses and income on it, and move money out of it
 * - "manage": change, archive and restore it
 *
 * Without any of the three, an account is private: the member does not know of it, as if
 * it did not exist. Where it shows all the same, as the account that an expense was paid
 * from or that a transfer can go to, it is only "PRIVATE_ACCOUNT" of its owner.
 *
 * Only the owner deletes an account and changes who may do what
 * ("account_sharing_service.ts").
 *
 * Locking: a write locks the account first and asks here after that, in a query
 * of its own, which sees what the lock waited for.
 */

export type Rights = {
  view: boolean
  spend: boolean
  manage: boolean
}

export type Access = Rights & { owner: boolean }

/** What a private account is called to everyone but its owner */
export const PRIVATE_ACCOUNT = 'Private account'

/** Whether the member knows of an account, from what "accessTo" says of it */
export const isKnown = (rights: Rights | undefined) =>
  rights !== undefined && (rights.view || rights.spend || rights.manage)

/**
 * What the member may do with each of these accounts. One that no member of the
 * household owns is not in the result, so ask with "?.", which gives no right.
 */
export async function accessTo(
  member: Member,
  accountIds: (number | null | undefined)[],
  client?: QueryClientContract
): Promise<Map<number, Access>> {
  const rows: (Access & { id: number })[] = await rightsOn(
    reachable(member, client).whereIn('accounts.id', accountIds.filter(isId)),
    member
  )

  return new Map(rows.map(({ id, ...access }) => [id, access]))
}

/** The rows of "accessTo", for a query that starts with "reachable" */
function rightsOn(accounts: ReturnType<typeof reachable>, member: Member) {
  return accounts
    .select('accounts.id')
    .select(db.raw('accounts.user_id = ? as owner', [member.id]))
    .select(db.raw(`${allowed('view')} as view`, [member.id]))
    .select(db.raw(`${allowed('spend')} as spend`, [member.id]))
    .select(db.raw(`${allowed('manage')} as manage`, [member.id]))
}

/**
 * The accounts that entries name, each with what "accessTo" says of it, for "isPrivate"
 * and "changeableEntries", in one query. Also those of former members, which have no
 * rights. Ask "isPrivate" before showing anything of one.
 */
export async function accountsNamed(member: Member, ids: number[]): Promise<Account[]> {
  const rights = rightsOn(reachable(member).whereIn('accounts.id', ids), member).toSQL()
  const accounts = await Account.query()
    .whereIn('accounts.id', ids)
    .joinRaw(`left join (${rights.sql}) as access on access.id = accounts.id`, [
      ...(rights.bindings as any[]),
    ])
    .select('accounts.*')
    .select(db.raw('to_json(access) as access'))
  for (const { $extras } of accounts) $extras.isKnown = isKnown($extras.access ?? undefined)

  return accounts
}

/**
 * The accounts that the member knows of, archived ones too, each with what "accessTo" says
 * of it in "$extras.access". In SQL that is "access", to leave out a figure that they may
 * not see before PostgreSQL works it out.
 */
export function knownWithAccess(member: Member) {
  const rights = rightsOn(knownAccounts(member), member).toSQL()

  return Account.query()
    .joinRaw(`join (${rights.sql}) as access on access.id = accounts.id`, [
      ...(rights.bindings as any[]),
    ])
    .select('accounts.*')
    .select(db.raw('to_json(access) as access'))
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
 * of a form. Private ones too, as a transfer can go to them: take what the member may not
 * know of those through "ifKnown". The caller selects its own columns of "accounts".
 */
export function accountsToChoose(member: Member) {
  return reachable(member).select(db.raw(`${allowed('spend')} as "canSpend"`, [member.id]))
}

/** Whether there is any account that the member can add expenses to, as a form offers them */
export async function canSpendFromAny(member: Member): Promise<boolean> {
  const found = await reachable(member)
    .whereNull('accounts.archived_at')
    .whereRaw(allowed('spend'), [member.id])
    .select('accounts.id')
    .first()

  return found !== null
}

/**
 * The accounts that the member knows of: their own, and those of other members that they
 * were given something on. The caller selects its own columns of "accounts".
 */
export function knownAccounts(member: Member, client?: QueryClientContract) {
  return reachable(member, client).whereRaw(KNOWN, [member.id])
}

/** Their ids, archived ones too, for "whereIn" */
export function knownAccountIds(member: Member, client?: QueryClientContract) {
  return knownAccounts(member, client).select('accounts.id')
}

/**
 * Something of an account as a column of "accountsToChoose", null on a private one.
 * "column" is SQL of ours, never what someone typed.
 */
export function ifKnown({ id }: Member, column: string, name: string) {
  return db.raw(`case when ${KNOWN} then ${column} end as "${name}"`, [id])
}

/**
 * Loads accounts that old rows or the rows of others name, with whether the member knows
 * of them, which "isPrivate" needs. In the query itself, so it costs no other.
 */
export function withKnown<Query extends ModelQueryBuilderContract<any>>(
  accounts: Query,
  member: Member
): Query {
  accounts.select('accounts.*').select(
    db.raw(
      `(accounts.user_id = ? or exists (
        select 1 from account_permissions as given
        where given.account_id = accounts.id and given.household_id = ? and given.user_id = ?
      )) as "isKnown"`,
      [member.id, member.householdId, member.id]
    )
  )
  return accounts
}

/** Whether only its owner may know its name. Also for one that was loaded without "withKnown". */
export const isPrivate = (account: Account) => account.$extras.isKnown !== true

/**
 * A figure of an account as a column of "knownAccounts": null on those whose balance the
 * member may not see, for which PostgreSQL does not even work it out. "figure" is SQL of
 * ours, never what someone typed.
 */
export function ifViewable({ id }: Member, figure: string, name: string) {
  return db.raw(`case when ${allowed('view')} then ${figure} end as "${name}"`, [id])
}

/**
 * Which of these entries the member can change and delete ("refusalToChange"), for the
 * screens. The entries come from "loadDetails" for that member, which has read the rights,
 * so this needs no query. The services ask again when something is written.
 */
export function changeableEntries(entries: Transaction[]): Set<number> {
  const access = new Map<number, Access>()
  for (const { id, fromAccount, toAccount } of entries) {
    if (!fromAccount && !toAccount) throw new Error(`Load entry ${id} with "loadDetails" first`)
    for (const account of [fromAccount, toAccount]) {
      if (account?.$extras.access) access.set(account.id, account.$extras.access)
    }
  }
  const changeable = entries.filter((entry) => refusal(entry, access) === null)

  return new Set(changeable.map((entry) => entry.id))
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
  const hidden = reachable(member)
    .select('accounts.id')
    .whereRaw(`not ${allowed('view')}`, [member.id])
  // By who has left, as mostly nobody has, and then PostgreSQL looks at no entries
  const paidByFormer = db
    .from('transactions')
    .select('id')
    .where({ household_id: member.householdId, type: 'expense' })
    .whereIn('from_owner_id', formerMemberIds(member))

  const found = await db
    .query()
    .select(db.raw('1 as found'))
    .whereExists(hidden)
    .orWhereExists(paidByFormer)
    .first()
  return found !== null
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

export const accountsOf = ({ fromAccountId, toAccountId }: Sides) => [fromAccountId, toAccountId]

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

export async function canViewAny(
  member: Member,
  accountIds: (number | null)[],
  client?: QueryClientContract
) {
  const access = await accessTo(member, accountIds, client)

  return [...access.values()].some(({ view }) => view)
}
