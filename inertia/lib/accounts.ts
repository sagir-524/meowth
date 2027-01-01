import { CreditCard, Landmark, Smartphone, Banknote } from '@lucide/vue'
import { usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { archivedLabel, formerLabel } from '~/lib/entries'

export type AccountType = Data.Account['type']

/** What the dashboard has of an account */
export type AccountSummary = Pick<
  Data.Account,
  'id' | 'name' | 'type' | 'userId' | 'owner' | 'balance' | 'card'
>

/** In the order the groups are shown */
export const accountTypes = [
  { type: 'bank', label: 'Bank', group: 'Bank', icon: Landmark },
  { type: 'wallet', label: 'Mobile wallet', group: 'Mobile wallets', icon: Smartphone },
  { type: 'cash', label: 'Cash', group: 'Cash', icon: Banknote },
  { type: 'card', label: 'Credit card', group: 'Credit cards', icon: CreditCard },
] as const

export function personName(person: Data.User) {
  return person.fullName || person.email
}

/** "Personal · You" or "Personal · Shanta", or nothing for a household cost */
export function usePersonalLabel() {
  const page = usePage()

  return (person: { id: number; name: string; former?: boolean } | null) =>
    person &&
    `Personal · ${person.id === page.props.user?.id ? 'You' : formerLabel(person.name, person.former)}`
}

/** What someone was given on another's account, or nothing if that is nothing */
export function rightsText({ access }: Pick<Data.Account, 'access'>) {
  const parts = [
    access.view && 'see its balance',
    access.spend && 'add expenses',
    access.manage && 'manage it',
  ].filter((part) => part !== false)
  if (!parts.length) return ''

  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]
  return `You can ${list}.`
}

/** Any account that is shown by its name. The owner is missing on made-up choices only. */
export type NamedAccount = {
  name: string
  archived?: boolean
  userId?: number
  owner?: string
  /** Its owner has left the household, so its own name is not sent */
  former?: boolean
}

/**
 * The accounts that a form offers to take money from: those the person can add
 * expenses to. "keep" are those already chosen or saved, which stay as the choice
 * even without that right.
 */
export function usableAccounts<T extends { id: number; canSpend?: boolean }>(
  accounts: T[],
  ...keep: (string | number | null | undefined)[]
) {
  const kept = keep.map(String)
  return accounts.filter((account) => account.canSpend || kept.includes(String(account.id)))
}

/**
 * The accounts to choose from, with those that what is being changed already uses and that
 * are no choice any more, as they are archived
 */
export function withUsed<Account extends { id: number }, Used extends { id: number }>(
  accounts: Account[],
  ...used: (Used | null | undefined)[]
) {
  // Not by "archived", which is not told of a private account
  const missing = used.filter((one) => one && !accounts.some(({ id }) => id === one.id))
  return [...accounts, ...missing.map((account) => ({ ...account!, canSpend: false }))]
}

/**
 * How to name accounts. Two people can use the same name for theirs, so those
 * that are not one's own come with their owner.
 */
export function useAccountNames() {
  const page = usePage()

  /** Whose it is, or nothing for one's own */
  const ownerOf = ({ userId, owner }: NamedAccount) =>
    userId === page.props.user?.id ? undefined : owner

  /** "City Bank", or "City Bank (Shanta)", for use within a line of text */
  const accountName = (account: NamedAccount) => {
    const owner = ownerOf(account)
    if (account.former) return `Account of ${formerLabel(owner!, true)}`

    return archivedLabel(owner ? `${account.name} (${owner})` : account.name, account.archived)
  }

  return { ownerOf, accountName }
}
