import type { Component } from 'vue'
import {
  ArrowLeftRight,
  CalendarClock,
  ChartColumn,
  HandCoins,
  House,
  PiggyBank,
  Tags,
  UsersRound,
  Wallet,
} from '@lucide/vue'
import type { urlFor } from '~/client'
import { openNewEntry } from '~/lib/entry_form'

export interface NavItem {
  route: Parameters<typeof urlFor>[0]
  label: string
  icon: Component
}

/**
 * Every top-level area of the app, in menu order. The sidebar, the tablet rail
 * and the phone bottom bar are all drawn from this list. Items that do not fit
 * in the bottom bar move into its "More" sheet.
 */
export const navItems: NavItem[] = [
  { route: 'dashboard', label: 'Dashboard', icon: House },
  { route: 'transactions.index', label: 'Transactions', icon: ArrowLeftRight },
  { route: 'budgets.index', label: 'Budgets', icon: PiggyBank },
  { route: 'accounts.index', label: 'Accounts', icon: Wallet },
  { route: 'scheduled.index', label: 'Scheduled', icon: CalendarClock },
  { route: 'loans.index', label: 'Loans', icon: HandCoins },
  { route: 'reports.index', label: 'Reports', icon: ChartColumn },
  { route: 'categories.index', label: 'Categories', icon: Tags },
  { route: 'households.show', label: 'Household', icon: UsersRound },
]

export interface AddAction {
  /** Accessible name, such as "Add transaction". */
  label: string
  onSelect: () => void
}

/**
 * The primary "Add" button: in the centre of the phone bottom bar and at the
 * top of the sidebar. It is not rendered while this is `null`.
 */
export const addAction: AddAction | null = { label: 'Add transaction', onSelect: openNewEntry }
