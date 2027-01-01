import Account from '#models/account'
import { displayNameSql } from '#models/user'
import {
  ifViewable,
  knownAccounts,
  knownWithAccess,
  type Access,
} from '#services/access/account_access_service'
import type { HouseholdRef, Member, PersonRef } from '#services/members/member'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import db from '@adonisjs/lucid/services/db'
import type { ReadOptions } from '#utils/in_transaction'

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

/** An account that the member knows of. The figures are null without "See balance". */
export type KnownBalance = {
  /** Its own columns still have the opening balance and the limit */
  account: Account
  access: Access
  balance: number | null
  /** Null on what is not a card, too */
  card: CardStatus | null
  /** In any household. Null for everyone but the owner, as only they can delete it. */
  hasEntries: boolean | null
}

/**
 * Every account that the member knows of, archived ones too, as they may see it, by name,
 * all in one query. A balance that they may not see is not even worked out.
 */
export async function listKnownBalances(member: Member): Promise<KnownBalance[]> {
  const accounts = await knownWithAccess(member)
    .select(db.raw(`case when access.view then ${BALANCE} end as balance`))
    .select(db.raw(`case when access.owner then ${HAS_ENTRIES} end as "hasEntries"`))
    .orderByRaw('lower(accounts.name), accounts.id')

  return accounts.map((account) => {
    const { access, hasEntries } = account.$extras as Pick<KnownBalance, 'access' | 'hasEntries'>
    const { balance, card } = access.view ? toBalance(account) : { balance: null, card: null }

    return { account, access, balance, card, hasEntries }
  })
}

/** An account with what a short list shows of it. The figures are null without "See balance". */
export type AccountSummary = {
  id: number
  name: string
  type: Account['type']
  userId: number
  owner: string
  balance: number | null
  /** Null on what is not a card, too */
  card: CardStatus | null
}

/**
 * The active accounts that the member knows of, as they may see them, by name, all in one
 * query. The accounts page needs more, which "accountOverview" has.
 */
export async function accountSummaries(member: Member): Promise<AccountSummary[]> {
  const rows: (Omit<AccountSummary, 'card'> & { creditLimit: number | null })[] =
    await knownAccounts(member)
      .join('users', 'users.id', 'accounts.user_id')
      .whereNull('accounts.archived_at')
      .select('accounts.id', 'accounts.name', 'accounts.type', 'accounts.user_id as userId')
      .select(db.raw(`${displayNameSql} as owner`))
      .select(ifViewable(member, BALANCE, 'balance'))
      .select(ifViewable(member, 'accounts.credit_limit', 'creditLimit'))
      .orderByRaw('lower(accounts.name), accounts.id')

  return rows.map(({ creditLimit, ...account }) => ({
    ...account,
    card:
      account.balance === null || creditLimit === null
        ? null
        : cardStatus(account.balance, creditLimit),
  }))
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

export type BalanceWithout = {
  account: Account
  balance: number
  /** What it would be without the entries of the household */
  without: number
}

/**
 * The accounts of a person, archived ones too, whose balance would be another one
 * without the entries of a household. For whoever is about to delete it.
 */
export async function ownBalancesWithout({ id, householdId }: Member): Promise<BalanceWithout[]> {
  const query = withBalance()
  const accounts = await query
    .select(query.client.raw(`${moved(IN_HOUSEHOLD)} as moved`, inHousehold(householdId)))
    .where('user_id', id)
    .orderByRaw('lower(name), id')

  return accounts
    .map((account) => {
      const { balance } = toBalance(account)
      const change: number = account.$extras.moved
      return { account, balance, without: balance - change }
    })
    .filter(({ balance, without }) => balance !== without)
}

/**
 * Adds what the entries of a household did to each account of its former members to
 * the opening balance of that account. Call it in the transaction that deletes those
 * entries, with them and the accounts locked: the balances are then the same as before.
 * Not for those who have deleted their login, as nobody is left to see theirs.
 */
export async function keepBalancesOfFormer(
  { householdId }: HouseholdRef,
  client: TransactionClientContract
): Promise<void> {
  await client.rawQuery(
    `update accounts set opening_balance = opening_balance + ${moved(IN_HOUSEHOLD)}, updated_at = now()
      where user_id in (
        select user_id from household_members where household_id = ? and left_at is not null
      ) and user_id in (select id from users where deleted_at is null) and id in (
        select from_account_id from transactions where household_id = ?
        union select to_account_id from transactions where household_id = ?
      )`,
    [...inHousehold(householdId), householdId, householdId, householdId]
  )
}

/**
 * What entries did to an account: all of them, or those that a condition keeps. The
 * only place with this sum, so that what is moved is what was counted.
 */
const moved = (condition = '') =>
  `(coalesce((select sum(amount) from transactions where to_account_id = accounts.id ${condition}), 0)
    - coalesce((select sum(amount) from transactions where from_account_id = accounts.id ${condition}), 0))`

/** The balance of a row of "accounts" */
const BALANCE = `accounts.opening_balance + ${moved()}`

const HAS_ENTRIES = `(exists (select 1 from transactions where from_account_id = accounts.id)
  or exists (select 1 from transactions where to_account_id = accounts.id))`

const IN_HOUSEHOLD = 'and transactions.household_id = ?'
/** For both of its sides */
const inHousehold = (householdId: number) => [householdId, householdId]

function withBalance(client?: QueryClientContract) {
  const query = Account.query({ client })

  return query.select('*').select(query.client.raw(`${BALANCE} as balance`))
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
