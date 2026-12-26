import AccountTransformer from '#transformers/account_transformer'
import TransactionTransformer from '#transformers/transaction_transformer'
import { accountOverview } from '#services/accounts'
import { currentMonth } from '#services/dates'
import { categoryTotals, monthTotals } from '#services/reports'
import { recentEntries } from '#services/transactions'
import type { HttpContext } from '@adonisjs/core/http'

const RECENT_ENTRIES = 6
const TOP_CATEGORIES = 5

export default class DashboardController {
  async index({ inertia }: HttpContext) {
    const month = currentMonth()
    const { accounts, totals } = await accountOverview()
    const summary = await monthTotals(month)
    const spending = await categoryTotals(month, 'expense')
    const entries = await recentEntries(RECENT_ENTRIES)

    return inertia.render('dashboard', {
      accounts: AccountTransformer.transform(accounts.filter((item) => !item.account.archivedAt)),
      totals,
      summary,
      topCategories: spending.categories
        .slice(0, TOP_CATEGORIES)
        .map(({ categoryId, name, archived, total }) => ({ categoryId, name, archived, total })),
      entries: TransactionTransformer.transform(entries),
    })
  }
}
