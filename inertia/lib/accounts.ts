import { CreditCard, Landmark, Smartphone, Banknote } from '@lucide/vue'
import type { Data } from '@generated/data'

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
