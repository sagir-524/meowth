import Account from '#models/account'
import { memberIds } from '#services/household_members'
import type { HouseholdRef, PersonRef } from '#services/households'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * An account has one real balance. Its owner can use it in several households,
 * so a balance always counts the entries of all of them, never only those of the
 * household that is open. Callers check that the account may be seen there.
 */

/**
 * What is owed on a card. A bill payment is a transfer to the card, so it
 * lowers "owed".
 */
export type CardStatus = {
  /** The debt. Zero when the card is paid off or overpaid. */
  owed: number
  /** Money paid in beyond the debt, which the bank holds for you */
  overpaid: number
  /**
   * What can still be spent: the credit limit minus "owed" plus "overpaid". It
   * is negative on a card over its limit, by the amount it is over.
   */
  available: number
}

export type AccountBalance = {
  account: Account
  /** Paisa. Negative when more has left than arrived, as on a card in use. */
  balance: number
  /** Only on card accounts */
  card: CardStatus | null
}

type ReadOptions = { client?: QueryClientContract }

/**
 * The balance of every account of a household's members in one query, by name.
 * Archived accounts are left out unless asked for.
 */
export async function listBalances(
  household: HouseholdRef,
  options: ReadOptions & { includeArchived?: boolean } = {}
): Promise<AccountBalance[]> {
  const accounts = await withBalance(options.client)
    .whereIn('user_id', memberIds(household))
    .if(!options.includeArchived, (query) => query.whereNull('archived_at'))
    .orderByRaw('lower(name), id')

  return accounts.map(toBalance)
}

/**
 * The balance of every account that a person owns and has not archived, whichever
 * household is open
 */
export async function listOwnBalances(
  { id }: PersonRef,
  options: ReadOptions = {}
): Promise<AccountBalance[]> {
  const accounts = await withBalance(options.client)
    .where('user_id', id)
    .whereNull('archived_at')
    .orderByRaw('lower(name), id')

  return accounts.map(toBalance)
}

/**
 * The balance of one account, archived or not, or null if there is no such
 * account
 */
export async function findBalance(
  accountId: number,
  options: ReadOptions = {}
): Promise<AccountBalance | null> {
  const account = await withBalance(options.client).where('id', accountId).first()

  return account && toBalance(account)
}

export function cardStatus(balance: number, creditLimit: number): CardStatus {
  return {
    owed: Math.max(0, -balance),
    overpaid: Math.max(0, balance),
    available: creditLimit + balance,
  }
}

function withBalance(client?: QueryClientContract) {
  const query = Account.query({ client })

  return query.select('*').select(
    query.client.raw(
      `opening_balance
        + coalesce((select sum(amount) from transactions where to_account_id = accounts.id), 0)
        - coalesce((select sum(amount) from transactions where from_account_id = accounts.id), 0)
        as balance`
    )
  )
}

function toBalance(account: Account): AccountBalance {
  const balance: number = account.$extras.balance

  return {
    account,
    balance,
    // The database makes sure that cards, and only cards, have a limit
    card: account.creditLimit === null ? null : cardStatus(balance, account.creditLimit),
  }
}
