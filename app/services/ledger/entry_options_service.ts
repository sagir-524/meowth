import Account from '#models/account'
import Category from '#models/category'
import User, { displayNameSql } from '#models/user'
import db from '@adonisjs/lucid/services/db'
import {
  accountsToChoose,
  ifKnown,
  knownAccountIds,
  PRIVATE_ACCOUNT,
} from '#services/access/account_access_service'
import { onlyVisibleEntries } from '#services/access/visibility_service'
import { memberIds, membersOf } from '#services/members/household_member_service'
import { previousDay, today } from '#utils/dates'
import type { EntryFilters } from '#services/ledger/entry_query_service'
import type { Member } from '#services/members/member'
import { relate } from '#utils/relations'

/**
 * What can be chosen in the entry form and in the filters of the list: accounts,
 * categories and people of one household.
 */

/**
 * Whom the list is filtered by although they have left, so that the filter can name
 * them: they are not among the choices. Only for someone that an entry of the list
 * can name anyway, so that an id in the address tells nothing more. "people" are the
 * members, from "filterOptions".
 */
export async function formerChosen(
  member: Member,
  { personId, forWhom }: EntryFilters,
  people: User[]
) {
  const find = async (column: 'created_by' | 'personal_for_id', id: number | null) => {
    // Mostly it is a member, who has not left
    if (!id || people.some((person) => person.id === id)) return null
    const person = await User.query()
      .where('id', id)
      .whereIn(
        'id',
        db
          .from('household_members')
          .select('user_id')
          .where('household_id', member.householdId)
          .whereNotNull('left_at')
      )
      .whereIn('id', onlyVisibleEntries(db.from('transactions'), member).select(column))
      .first()

    return person && { id: person.id, name: person.displayName }
  }

  return {
    person: await find('created_by', personId),
    for: await find('personal_for_id', typeof forWhom === 'number' ? forWhom : null),
  }
}

/**
 * Everything the list can be filtered by, archived accounts and categories too. Not the
 * private accounts of others.
 */
export async function filterOptions(member: Member) {
  const accounts = await Account.query()
    .whereIn('id', knownAccountIds(member))
    .orderByRaw('lower(name), id')
  const categories = await Category.query()
    .where('householdId', member.householdId)
    .orderByRaw('lower(name), id')
  const people = await membersOf(member)

  const members = new Map(people.map((person) => [person.id, person]))
  for (const account of accounts) relate(account, 'user', members, account.userId)

  // Without those of someone who left since the accounts were read
  return { accounts: accounts.filter(({ user }) => user), categories, people }
}

export type EntryFormOptions = {
  /**
   * Active accounts of the household's members, by name. Those that are private come last:
   * a transfer can go to them, but nothing is told of them except whose they are.
   */
  accounts: {
    id: number
    name: string
    /** Null on a private one */
    type: Account['type'] | null
    /** Two people can use the same name, so the owner is shown beside it */
    userId: number
    owner: string
    /** Whether the person can add expenses to it, which others' accounts need leave for */
    canSpend: boolean
  }[]
  /** Active categories, by name */
  categories: {
    id: number
    name: string
    kind: Category['kind']
    parentId: number | null
  }[]
  /** The members of the household, the signed-in person first, the others by name */
  people: { id: number; name: string }[]
  /** The signed-in person's active cash account, the oldest if they have several */
  ownCashAccountId: number | null
  today: string
  yesterday: string
}

/**
 * What the forms for entries, loans and scheduled costs offer. Someone waits for it with
 * the form open, so it takes three light queries and reads no balances.
 */
export async function entryFormOptions(member: Member): Promise<EntryFormOptions> {
  const { id: userId, householdId } = member
  type Row = Omit<EntryFormOptions['accounts'][number], 'name'> & { name: string | null }
  const rows: Row[] = await accountsToChoose(member)
    .join('users', 'users.id', 'accounts.user_id')
    .whereNull('accounts.archived_at')
    .select('accounts.id', 'accounts.user_id as userId')
    .select(ifKnown(member, 'accounts.name', 'name'), ifKnown(member, 'accounts.type', 'type'))
    .select(db.raw(`${displayNameSql} as owner`))
    .orderByRaw('lower(accounts.name), accounts.id')
  const accounts = [
    ...rows.flatMap(({ name, ...row }) => (name === null ? [] : { ...row, name })),
    // In an order that says nothing about their names
    ...rows
      .filter(({ name }) => name === null)
      .sort((a, b) => a.owner.localeCompare(b.owner, 'en') || a.id - b.id)
      .map((row) => ({ ...row, name: PRIVATE_ACCOUNT })),
  ]
  const categories: EntryFormOptions['categories'] = await db
    .from('categories')
    .select('id', 'name', 'kind', 'parent_id as parentId')
    .where('household_id', householdId)
    .whereNull('archived_at')
    .orderByRaw('lower(name), id')
  const people: EntryFormOptions['people'] = await db
    .from('users')
    .whereIn('id', memberIds(member))
    .select('id', db.raw(`${displayNameSql} as name`))
    .orderByRaw(`id = ? desc, lower(${displayNameSql}), id`, [userId])
  const ownCash = accounts
    .filter((account) => account.type === 'cash' && account.userId === userId)
    .map((account) => account.id)
  const now = today()

  return {
    accounts,
    categories,
    people,
    ownCashAccountId: ownCash.length ? Math.min(...ownCash) : null,
    today: now,
    yesterday: previousDay(now),
  }
}
