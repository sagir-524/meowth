import { CreditCard, Landmark, Smartphone, Banknote } from '@lucide/vue'
import { usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { archivedLabel } from '~/lib/entries'

export type AccountType = Data.Account['type']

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

/** Any account that is shown by its name. The owner is missing on made-up choices only. */
export type NamedAccount = { name: string; archived?: boolean; userId?: number; owner?: string }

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
    return archivedLabel(owner ? `${account.name} (${owner})` : account.name, account.archived)
  }

  return { ownerOf, accountName }
}
