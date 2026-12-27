import Account from '#models/account'
import AccountPermission from '#models/account_permission'
import HouseholdMember from '#models/household_member'
import db from '@adonisjs/lucid/services/db'
import { memberIds } from '#services/household_members'
import type Loan from '#models/loan'
import type Transaction from '#models/transaction'
import type { Member } from '#services/households'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'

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

/**
 * The ids of the accounts whose balance the member may see, archived ones too,
 * for "whereIn" in the query of a list
 */
export function viewableAccountIds(member: Member) {
  return reachable(member).select('accounts.id').whereRaw(allowed('view'), [member.id])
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
 * Whether the member may see a loan of the household with its amounts: one they
 * added, and one that used an account they can view. A loan from before the app
 * is only for the person who added it.
 */
export async function canSeeLoan(
  member: Member,
  loan: Pick<Loan, 'id' | 'createdBy' | 'predatesApp'>,
  client?: QueryClientContract
): Promise<boolean> {
  if (loan.createdBy === member.id) return true
  if (loan.predatesApp) return false

  const entries: { from: number | null; to: number | null }[] = await (client ?? db)
    .from('transactions')
    .where('loan_id', loan.id)
    .select('from_account_id as from', 'to_account_id as to')
  return canViewAny(
    member,
    entries.flatMap(({ from, to }) => [from, to]),
    client
  )
}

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
    const person = isId(userId)
      ? await HouseholdMember.query({ client: trx }).where({ householdId, userId }).first()
      : null
    if (!person) throw new AccessError('person', 'This person is not in this household')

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

/** The accounts of the household's members, with what the member was given on each */
function reachable({ id, householdId }: Member, client?: QueryClientContract) {
  return (client ?? db)
    .from('accounts')
    .whereIn('accounts.user_id', memberIds({ householdId }))
    .leftJoin('account_permissions as given', (join) =>
      join
        .on('given.account_id', 'accounts.id')
        .andOnVal('given.household_id', householdId)
        .andOnVal('given.user_id', id)
    )
}

/** The rule itself, for "reachable". It takes the id of the member. */
const allowed = (right: keyof Rights) =>
  `(accounts.user_id = ? or coalesce(given.can_${right}, false))`

async function canViewAny(
  member: Member,
  accountIds: (number | null)[],
  client?: QueryClientContract
) {
  const access = await accessTo(member, accountIds, client)

  return [...access.values()].some(({ view }) => view)
}
