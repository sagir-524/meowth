import type { Member } from '#services/members/member'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { reachable, allowed } from '#services/access/access_sql'
import { isId } from '#utils/ids'
import db from '@adonisjs/lucid/services/db'
import AccountPermission from '#models/account_permission'
import type Transaction from '#models/transaction'
import { memberIds } from '#services/members/household_member_service'
import type Account from '#models/account'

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
 * The accounts of the household's members, for a query that shows their figures with
 * "ifViewable". The caller selects its own columns of "accounts".
 */
export function accountsToShow(member: Member) {
  return reachable(member)
}

/**
 * A figure of an account as a column of "accountsToShow": null on those whose balance the
 * member may not see, for which PostgreSQL does not even work it out. "figure" is SQL of
 * ours, never what someone typed.
 */
export function ifViewable({ id }: Member, figure: string, name: string) {
  return db.raw(`case when ${allowed('view')} then ${figure} end as "${name}"`, [id])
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
