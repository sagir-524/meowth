import User from '#models/user'
import Account from '#models/account'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { accessTo, givenAccess, type Access, type GivenAccess } from '#services/account_access'
import {
  findBalance,
  listBalances,
  listOwnBalances,
  type AccountBalance,
  type CardStatus,
} from '#services/balances'
import { lockPerson } from '#services/email_tokens'
import { memberIds } from '#services/household_members'
import type { HouseholdRef, Member, PersonRef } from '#services/households'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Creating, changing, archiving and deleting accounts. An account belongs to the
 * person who added it, who uses it in every household they belong to. So the
 * accounts of a household are those of its members, and any other does not exist
 * there. The owner decides which members may record entries on it and change it
 * (see app/services/account_access.ts), and only the owner can delete it.
 *
 * Whether an account is empty or has entries counts all households, not only the
 * open one.
 *
 * Changes to an existing account lock it "for update", which waits for entries
 * being saved (see the ledger service) and makes later ones wait.
 */

export type AccountType = Account['type']

export type AccountField = 'account' | 'name'

/**
 * Thrown for input that breaks a business rule. The message can be shown to
 * people. "account" means the account itself, not one input.
 */
export class AccountError extends Error {
  name = 'AccountError'

  constructor(
    readonly field: AccountField,
    message: string
  ) {
    super(message)
  }
}

/** Amounts are paisa. Fields that the account type does not use are ignored. */
export type AccountInput = {
  name: string
  /** Bank, wallet and cash. May be negative. */
  openingBalance?: number
  /**
   * Cards only: the debt before the first entry. Negative if the card was
   * overpaid then.
   */
  amountOwed?: number
  /**
   * For a change: the opening balance as it was stored when the form was opened,
   * negative on a card with debt. It can have changed by itself since, when a
   * household that its owner has left was deleted ("balances.ts").
   */
  openingWas?: number
  creditLimit?: number
  statementDay?: number
  dueDay?: number
}

const MAX_ID = 2_147_483_647
const OPENING_CHANGED =
  'The opening balance has changed since you opened this, so nothing was saved. Reload the page and try again'
const NAME_TAKEN = 'accounts_active_name_unique'

/**
 * How many accounts a person can add, archived ones included. The cash account
 * that comes with their first household is given whatever the number, so that
 * joining one never fails.
 */
export const MAX_ACCOUNTS = 50

type UserRef = { id: number }

/** An account as one member sees it. Nothing here tells what they may not know. */
export type ListedAccount = {
  /** With "user" loaded. Its own columns still have the opening balance and the limit. */
  account: Account
  access: Access
  /** What others were given on it here. Null for everyone but the owner. */
  given: GivenAccess[] | null
  /** Null without "See balance" */
  balance: number | null
  /** Null without "See balance" too, and on what is not a card */
  card: CardStatus | null
  /** Null for everyone but the owner, as only they can delete it */
  hasEntries: boolean | null
}

export type AccountOverview = {
  /** Every account of the household's members, archived ones too, by name */
  accounts: ListedAccount[]
  /** Totals of the accounts that are not archived and whose balance the member can see */
  totals: AccountTotals
  /** How many accounts that are not archived the totals leave out, as they are private */
  hiddenAccounts: number
}

export type AccountTotals = {
  /** Bank, mobile wallets and cash together */
  money: number
  /** What is owed on all cards. An overpaid card does not lower it. */
  cardsOwed: number
}

/** The totals of a person's own accounts, whichever household is open */
export async function ownTotals(person: PersonRef): Promise<AccountTotals> {
  return totalsOf(await listOwnBalances(person))
}

/** Archived accounts are left out */
function totalsOf(balances: AccountBalance[]): AccountTotals {
  const totals = { money: 0, cardsOwed: 0 }
  for (const { account, balance, card } of balances) {
    if (account.archivedAt) continue
    if (card) totals.cardsOwed += card.owed
    else totals.money += balance
  }

  return totals
}

const NO_ACCESS: Access = { view: false, spend: false, manage: false, owner: false }

export async function accountOverview(member: Member): Promise<AccountOverview> {
  const balances = await listBalances(member, { includeArchived: true })
  const rights = await accessTo(
    member,
    balances.map(({ account }) => account.id)
  )
  const accessOf = ({ id }: Account) => rights.get(id) ?? NO_ACCESS
  const people = await User.query().whereIn(
    'id',
    balances.map(({ account }) => account.userId)
  )
  for (const { account } of balances) {
    account.$setRelated(
      'user',
      people.find((person) => person.id === account.userId)!
    )
  }
  const used: { id: number }[] = await db
    .from('accounts')
    .select('id')
    .where('user_id', member.id)
    .where((either) =>
      either
        .whereExists(db.from('transactions').whereColumn('from_account_id', 'accounts.id'))
        .orWhereExists(db.from('transactions').whereColumn('to_account_id', 'accounts.id'))
    )
  const usedIds = new Set(used.map((row) => row.id))
  const given = await givenAccess(member)

  return {
    accounts: balances.map(({ account, balance, card }) => {
      const access = accessOf(account)

      return {
        account,
        access,
        given: access.owner ? (given.get(account.id) ?? []) : null,
        balance: access.view ? balance : null,
        card: access.view ? card : null,
        hasEntries: access.owner ? usedIds.has(account.id) : null,
      }
    }),
    totals: totalsOf(balances.filter(({ account }) => accessOf(account).view)),
    hiddenAccounts: balances.filter(({ account }) => !account.archivedAt && !accessOf(account).view)
      .length,
  }
}

/**
 * An account of a member of the household, or a "row not found" error, which is
 * shown as a 404
 */
export async function findAccountOrFail(
  household: HouseholdRef,
  id: number,
  client?: TransactionClientContract
) {
  // An id that does not fit the column would be a database error instead
  const safeId = Number.isInteger(id) && id > 0 && id <= MAX_ID ? id : 0

  return Account.query({ client })
    .where('id', safeId)
    .whereIn('userId', memberIds(household))
    .firstOrFail()
}

/**
 * Adds an account that belongs to this person. It locks their row, which entries
 * being saved wait for while they hold account locks, so never call it in a
 * transaction that has locked an account.
 */
export async function createAccount(
  type: AccountType,
  input: AccountInput,
  user: UserRef
): Promise<Account> {
  return mapConflicts(() =>
    // A savepoint inside a larger transaction, so that a taken name does not end it
    db.transaction(async (client) => {
      // So that two requests at once cannot both add the last one
      await lockPerson(user.id, client)
      const owned = await Account.query({ client }).where('userId', user.id)
      if (owned.length >= MAX_ACCOUNTS) {
        throw new AccountError(
          'account',
          `You have ${MAX_ACCOUNTS} accounts, archived ones included, which is the most you can have. To add another, delete one that has no entries`
        )
      }

      return Account.create({ ...toColumns(type, input), type, userId: user.id }, { client })
    })
  )
}

/**
 * Changes an account. Its type stays, and archived accounts cannot be changed.
 *
 * Someone who may change it but not see its balance cannot change what would give
 * the balance away: the opening balance and a card's credit limit. Those are left
 * as they are, whatever is sent, and the outcome is the same for every value, so
 * that nobody can find the balance by guessing. For everyone, a figure that is
 * missing stays as it is, and so does an opening balance that they did not change.
 */
export async function updateAccount(
  id: number,
  input: AccountInput,
  member: Member
): Promise<Account> {
  return mapConflicts(() =>
    db.transaction(async (client) => {
      const { account, access } = await lockAccount(id, 'manage', member, client)
      // A new opening balance could give an archived account a hidden balance
      if (account.archivedAt) {
        throw new AccountError('account', 'Restore this account before changing it')
      }

      const changes = toChanges(account.type, input, access.view)
      // Nothing is said about it to someone who may not see it, as it is not in there
      if (changes.openingBalance !== undefined && input.openingWas !== undefined) {
        if (changes.openingBalance === input.openingWas) delete changes.openingBalance
        else if (account.openingBalance !== input.openingWas) {
          throw new AccountError('account', OPENING_CHANGED)
        }
      }

      return account.merge(changes).save()
    })
  )
}

/**
 * Hides an account that is no longer used. Only an empty one, because money in
 * a hidden account would make the totals wrong.
 */
export async function archiveAccount(id: number, member: Member): Promise<Account> {
  return db.transaction(async (client) => {
    const { account } = await lockAccount(id, 'manage', member, client)
    if (account.archivedAt) return account

    // Read after the lock, so that it includes what the lock waited for
    const { balance } = (await findBalance(account.id, { client }))!
    if (balance !== 0) {
      throw new AccountError('account', 'Move or spend the remaining balance first')
    }

    account.archivedAt = DateTime.now()
    return account.save()
  })
}

export async function restoreAccount(id: number, member: Member): Promise<Account> {
  let name = ''
  try {
    return await db.transaction(async (client) => {
      const { account } = await lockAccount(id, 'manage', member, client)
      name = account.name
      account.archivedAt = null
      return account.save()
    })
  } catch (error) {
    if (isConflict(error, NAME_TAKEN)) {
      throw new AccountError(
        'account',
        `"${name}" cannot be restored: another account now has this name. Rename that one first`
      )
    }
    throw error
  }
}

/** Removes an account that was never used. Scheduled costs just lose it. */
export async function deleteAccount(id: number, member: Member): Promise<Account> {
  return db.transaction(async (client) => {
    // Deleting it changes these rows, in all households of the owner, and paying
    // one locks the item first. For anyone else there are none.
    const { id: accountId } = await findAccountOrFail(member, id, client)
    await ScheduledItem.query({ client })
      .where({ accountId, accountOwnerId: member.id })
      .orderBy('id')
      .forUpdate()

    const { account } = await lockAccount(id, 'owner', member, client)
    const entry = await Transaction.query({ client })
      .where('fromAccountId', account.id)
      .orWhere('toAccountId', account.id)
      .first()
    if (entry) {
      throw new AccountError('account', 'This account has entries, so it can only be archived')
    }

    await account.delete()
    return account
  })
}

/**
 * The cash account that a person gets with their first household (see the
 * households service), such as "Sagir's cash". If they have an account with
 * that name already, a number is added. The migration that gave earlier users an account
 * names them the same way.
 */
export async function createCashAccountFor(
  user: Pick<User, 'id' | 'fullName' | 'email'>,
  client: TransactionClientContract
): Promise<Account> {
  const first = user.fullName?.trim().split(/\s+/)[0] || user.email.split('@')[0]
  const base = `${first.slice(0, 80)}'s cash`

  for (let number = 1; ; number++) {
    const name = number === 1 ? base : `${base} ${number}`
    try {
      // A savepoint, so that a taken name does not end the whole transaction
      return await client.transaction((savepoint) =>
        Account.create({ name, type: 'cash', userId: user.id }, { client: savepoint })
      )
    } catch (error) {
      if (!isConflict(error, NAME_TAKEN)) throw error
    }
  }
}

/** Locks an account for a change that needs "Manage", or that only its owner can make */
async function lockAccount(
  id: number,
  needs: 'manage' | 'owner',
  member: Member,
  client: TransactionClientContract
): Promise<{ account: Account; access: Access }> {
  const { id: accountId } = await findAccountOrFail(member, id, client)
  const account = await Account.query({ client }).where('id', accountId).forUpdate().firstOrFail()

  // Asked after the lock, so that access taken away while it waited counts
  const rights = await accessTo(member, [accountId], client)
  const access = rights.get(accountId)
  if (!access?.[needs]) {
    throw new AccountError(
      'account',
      needs === 'owner'
        ? `Only its owner can delete "${account.name}"`
        : `You cannot change "${account.name}". Its owner can let you manage it`
    )
  }

  return { account, access }
}

function toColumns(type: AccountType, input: AccountInput) {
  const name = input.name.trim()

  if (type === 'card') {
    return {
      name,
      // Not "-0" for nothing owed
      openingBalance: input.amountOwed ? -input.amountOwed : 0,
      creditLimit: input.creditLimit!,
      statementDay: input.statementDay!,
      dueDay: input.dueDay!,
    }
  }

  return { name, openingBalance: input.openingBalance! }
}

/** The columns to change, without figures that are missing or may not be changed */
function toChanges(type: AccountType, input: AccountInput, seesBalance: boolean) {
  const columns: Partial<ReturnType<typeof toColumns>> = toColumns(type, input)
  const opening = type === 'card' ? input.amountOwed : input.openingBalance

  if (!seesBalance || opening === undefined) delete columns.openingBalance
  if (!seesBalance || input.creditLimit === undefined) delete columns.creditLimit

  return columns
}

async function mapConflicts<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (isConflict(error, NAME_TAKEN)) {
      throw new AccountError('name', 'Another account already has this name')
    }
    throw error
  }
}

function isConflict(error: unknown, constraint: string) {
  const { code, constraint: refusedBy } = error as { code?: string; constraint?: string }

  return code === '23505' && refusedBy === constraint
}
