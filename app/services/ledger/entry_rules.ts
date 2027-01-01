import Account from '#models/account'
import Category from '#models/category'
import Transaction from '#models/transaction'
import {
  accessTo,
  accountInCharge,
  cannotSpend,
  isKnown,
  refusalToChange,
  type Rights,
} from '#services/access/account_access_service'
import { canSeeEntry } from '#services/access/visibility_service'
import { isMember, memberIds } from '#services/members/household_member_service'
import { isDate, today } from '#utils/dates'
import { isId } from '#utils/ids'
import { amountProblem } from '#shared/money'
import LedgerException from '#exceptions/ledger_exception'
import type { HouseholdRef, Member } from '#services/members/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * The locks and checks of every change of an entry. Loans and scheduled costs use them
 * too, as they also write entries, and limits lock their category here. "ledger_service.ts" says in which order they are
 * taken, and who may do what.
 */

/** The amount and date rules of every entry, loan entries too */
export function checkAmountAndDate(amount: number, date: string) {
  const problem = amountProblem(amount)
  if (problem) throw new LedgerException('amount', problem)
  if (!isDate(date)) {
    throw new LedgerException('date', 'Enter a valid date')
  }
  if (date > today()) {
    throw new LedgerException('date', 'The date cannot be in the future')
  }
}

/**
 * Refuses a person from elsewhere, or who has left, like one who does not exist. The
 * one it had can stay, whoever that is.
 */
export async function checkPerson(
  household: HouseholdRef,
  personalForId: number | null,
  client: TransactionClientContract,
  current?: number | null
) {
  if (personalForId === null || personalForId === current) return
  if (!isId(personalForId) || !(await isMember(household, personalForId, client))) {
    throw new LedgerException('personalForId', 'This person is not in your household')
  }
}

const MISSING = 'This account does not exist'

/**
 * What is wrong with choosing an account, in words for people, or null. "kept" is for one
 * that was saved there before, which can stay when it is archived. Ask it with the account
 * locked, and with the rights that were read after that. One that is private to the member
 * does not exist for them, except as what a transfer goes to.
 */
export function accountProblem(
  account: Pick<Account, 'name' | 'archivedAt'> | undefined,
  rights: Rights | undefined,
  { kept, needsSpend }: { kept: boolean; needsSpend: boolean }
): string | null {
  // Without rights, its owner has left the household while this waited for the lock
  if (!account || !rights) return MISSING
  if (needsSpend && !rights.spend) return isKnown(rights) ? cannotSpend(account) : MISSING
  if (account.archivedAt && !kept) {
    return isKnown(rights) ? `"${account.name}" is archived. Choose another account` : MISSING
  }
  return null
}

/** The same for a category, which has to be of one kind */
export function categoryProblem(
  category: Pick<Category, 'name' | 'kind' | 'archivedAt'> | null,
  kind: Category['kind'],
  { kept }: { kept: boolean }
): string | null {
  if (!category) return 'This category does not exist'
  if (category.kind !== kind) return `"${category.name}" is not an ${kind} category`
  if (category.archivedAt && !kept) {
    return `"${category.name}" is archived. Choose another category`
  }
  return null
}

/** The accounts of an entry, or of one that is about to be saved */
type Sides = Pick<Transaction, 'fromAccountId' | 'toAccountId'>

/** Whose the accounts of an entry are. Every row has them beside the accounts. */
export type Owners = { fromOwnerId: number | null; toOwnerId: number | null }

/**
 * Locks "for share" and checks the accounts of a new or changed entry, and
 * locks the ones it had. It can keep an archived account it already has. The
 * member needs "Add expenses" on the account in charge, and on the one that was.
 * Returns the owners, which have to be saved with the accounts.
 */
export async function checkAccounts(
  member: Member,
  row: Sides,
  current: Transaction | null,
  client: TransactionClientContract
): Promise<Owners> {
  const currentAccounts = [current?.fromAccountId, current?.toAccountId]
  const accounts = await lockAccounts(
    member,
    [row.fromAccountId, row.toAccountId, ...currentAccounts],
    client
  )
  if (current) await checkCanChange(member, current, accounts, client)
  const access = await accessTo(member, [row.fromAccountId, row.toAccountId], client)

  for (const field of ['fromAccountId', 'toAccountId'] as const) {
    const id = row[field]
    if (id === null) {
      continue
    }

    const account = accounts.find((item) => item.id === id)
    const problem = accountProblem(account, access.get(id), {
      kept: currentAccounts.includes(id),
      needsSpend: id === accountInCharge(row),
    })
    if (problem) throw new LedgerException(field, problem)
  }

  const ownerOf = (id: number | null) => accounts.find((item) => item.id === id)?.userId ?? null
  return { fromOwnerId: ownerOf(row.fromAccountId), toOwnerId: ownerOf(row.toAccountId) }
}

const HAS_FORMER =
  'This entry cannot be changed or deleted, because it is on an account of someone who has left the household'

/**
 * Refuses to change or delete an entry without "Add expenses" on its account, or with
 * an account of a former member. Call it with the accounts of the entry locked.
 */
export async function checkCanChange(
  member: Member,
  entry: Sides,
  accounts: Account[],
  client: TransactionClientContract
) {
  const refused = await refusalToChange(member, entry, client)
  if (refused === null) return
  // Their account is not named, as it could have got a new name since
  if (refused === 'former') throw new LedgerException('entry', HAS_FORMER)

  const account = accounts.find(({ id }) => id === accountInCharge(entry))!
  const access = await accessTo(member, [account.id], client)
  const named = isKnown(access.get(account.id)) ? `"${account.name}"` : 'a private account'
  throw new LedgerException(
    'entry',
    `You cannot change or delete this entry, because you cannot add expenses to ${named}`
  )
}

const GONE = 'This entry no longer exists'
const OF_A_LOAN = 'This entry belongs to a loan. Change it from the loan instead'

/** Loan entries too, so that "checkEntryIsThere" can say the right thing about them */
export async function lockEntry(
  id: number,
  { householdId }: HouseholdRef,
  client: TransactionClientContract
) {
  const entry = isId(id)
    ? await Transaction.query({ client }).where({ id, householdId }).forUpdate().first()
    : null
  if (!entry) throw new LedgerException('entry', GONE)

  return entry
}

/**
 * Refuses an entry that the member cannot see like one that does not exist, and a
 * loan entry they can see with where to change it. Call it with the accounts of
 * the entry locked, and before anything else is said about it. "withoutLoan" is for a
 * repayment of a loan that nobody can see any more.
 */
export async function checkEntryIsThere(
  member: Member,
  entry: Transaction,
  client: TransactionClientContract,
  { withoutLoan = false } = {}
) {
  if (!(await canSeeEntry(member, entry, client))) throw new LedgerException('entry', GONE)
  if (entry.type === 'loan' && !withoutLoan) throw new LedgerException('entry', OF_A_LOAN)
}

/** Accounts that no current member of the household owns are passed over */
export function lockAccounts(
  household: HouseholdRef,
  ids: (number | null | undefined)[],
  client: TransactionClientContract
) {
  return Account.query({ client })
    .whereIn('id', ids.filter(isId))
    .whereIn('userId', memberIds(household))
    .orderBy('id')
    .forShare()
}

/** Locks a category "for share", or gives null for one that the household does not have */
export async function lockCategory(
  { householdId }: HouseholdRef,
  id: number,
  client: TransactionClientContract
): Promise<Category | null> {
  if (!isId(id)) return null
  return Category.query({ client }).where({ id, householdId }).forShare().first()
}
