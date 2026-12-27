import type User from '#models/user'
import Account from '#models/account'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { findBalance, listBalances, type AccountBalance } from '#services/balances'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Creating, changing, archiving and deleting accounts. Everyone sees every
 * account, but only its owner, the person who added it, can change it. Entries
 * are not limited: anyone can record them on any account.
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
  creditLimit?: number
  statementDay?: number
  dueDay?: number
}

const MAX_ID = 2_147_483_647
const NAME_TAKEN = 'accounts_active_name_unique'

type UserRef = { id: number }

export type AccountOverview = {
  /** Every account, archived ones too, by name */
  accounts: (AccountBalance & { hasEntries: boolean })[]
  /** Totals of the accounts that are not archived */
  totals: {
    /** Bank, mobile wallets and cash together */
    money: number
    /** What is owed on all cards. An overpaid card does not lower it. */
    cardsOwed: number
  }
}

export async function accountOverview(): Promise<AccountOverview> {
  const balances = await listBalances({ includeArchived: true })
  const used: { id: number }[] = await db
    .from('transactions')
    .select('from_account_id as id')
    .whereNotNull('from_account_id')
    .union((query) =>
      query.from('transactions').select('to_account_id as id').whereNotNull('to_account_id')
    )
  const usedIds = new Set(used.map((row) => row.id))

  const totals = { money: 0, cardsOwed: 0 }
  for (const { account, balance, card } of balances) {
    if (account.archivedAt) continue
    if (card) totals.cardsOwed += card.owed
    else totals.money += balance
  }

  return {
    accounts: balances.map((item) => ({ ...item, hasEntries: usedIds.has(item.account.id) })),
    totals,
  }
}

/** An account by id, or a "row not found" error, which is shown as a 404 */
export async function findAccountOrFail(id: number, client?: TransactionClientContract) {
  // An id that does not fit the column would be a database error instead
  const safeId = Number.isInteger(id) && id > 0 && id <= MAX_ID ? id : 0

  return Account.query({ client }).where('id', safeId).firstOrFail()
}

/** Adds an account that belongs to this person */
export async function createAccount(
  type: AccountType,
  input: AccountInput,
  user: UserRef
): Promise<Account> {
  return mapConflicts(() =>
    // A savepoint inside a larger transaction, so that a taken name does not end it
    db.transaction((client) =>
      Account.create({ ...toColumns(type, input), type, userId: user.id }, { client })
    )
  )
}

/** Changes an account. Its type stays, and archived accounts cannot be changed. */
export async function updateAccount(
  id: number,
  input: AccountInput,
  user: UserRef
): Promise<Account> {
  return mapConflicts(() =>
    db.transaction(async (client) => {
      const account = await lockOwnAccount(id, user, client)
      // A new opening balance could give an archived account a hidden balance
      if (account.archivedAt) {
        throw new AccountError('account', 'Restore this account before changing it')
      }

      return account.merge(toColumns(account.type, input)).save()
    })
  )
}

/**
 * Hides an account that is no longer used. Only an empty one, because money in
 * a hidden account would make the totals wrong.
 */
export async function archiveAccount(id: number, user: UserRef): Promise<Account> {
  return db.transaction(async (client) => {
    const account = await lockOwnAccount(id, user, client)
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

export async function restoreAccount(id: number, user: UserRef): Promise<Account> {
  let name = ''
  try {
    return await db.transaction(async (client) => {
      const account = await lockOwnAccount(id, user, client)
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
export async function deleteAccount(id: number, user: UserRef): Promise<Account> {
  return db.transaction(async (client) => {
    // Deleting it changes these rows, and paying one locks the item first
    const { id: accountId } = await findAccountOrFail(id, client)
    await ScheduledItem.query({ client }).where({ accountId }).orderBy('id').forUpdate()

    const account = await lockOwnAccount(id, user, client)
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
 * households service), such as "Sagir's cash". If that name is
 * taken, a number is added. The migration that gave earlier users an account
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

/** Locks an account for a change, which only its owner can make */
async function lockOwnAccount(id: number, user: UserRef, client: TransactionClientContract) {
  const { id: accountId } = await findAccountOrFail(id, client)
  const account = await Account.query({ client }).where('id', accountId).forUpdate().firstOrFail()
  if (account.userId !== user.id) {
    throw new AccountError('account', `Only its owner can change "${account.name}"`)
  }

  return account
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
