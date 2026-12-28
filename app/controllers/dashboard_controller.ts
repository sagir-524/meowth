import AccountTransformer from '#transformers/account_transformer'
import TransactionTransformer from '#transformers/transaction_transformer'
import { changeableEntries, hasHiddenAccounts, lostRepayments } from '#services/account_access'
import { accountOverview } from '#services/accounts'
import { categoryTotals, contributions, monthTotals } from '#services/reports'
import { recentEntries } from '#services/transactions'
import { safeToSpend } from '#services/safe_to_spend'
import { currentMonth, today } from '#services/dates'
import { upcoming } from '#services/upcoming'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

const RECENT_ENTRIES = 6
const TOP_CATEGORIES = 5
/** "Coming up" shows what is overdue or due within these days */
const COMING_DAYS = 7
const COMING_ROWS = 5

export default class DashboardController {
  async index(ctx: HttpContext) {
    const { inertia } = ctx
    const member = memberOf(ctx)
    // One moment for every figure
    const now = new Date()
    const month = currentMonth(now)
    const { accounts } = await accountOverview(member)
    const summary = await monthTotals(member, month)
    const spending = await categoryTotals(member, month, 'expense')
    const entries = await recentEntries(member, RECENT_ENTRIES)
    const changeable = await changeableEntries(member, entries)

    const safe = await safeToSpend(member, { now })
    const coming = await upcoming(member, { days: COMING_DAYS, now })

    return inertia.render('dashboard', {
      accounts: AccountTransformer.transform(accounts.filter((item) => !item.account.archivedAt)),
      safe,
      coming: coming.slice(0, COMING_ROWS),
      comingMore: Math.max(0, coming.length - COMING_ROWS),
      today: today(now),
      summary,
      contributions: await contributions(member, month),
      /** Archived ones too: income and net leave out what is on them */
      hasHiddenAccounts: await hasHiddenAccounts(member),
      topCategories: spending.categories
        .slice(0, TOP_CATEGORIES)
        .map(({ categoryId, name, archived, total }) => ({ categoryId, name, archived, total })),
      entries: TransactionTransformer.transform(
        entries,
        changeable,
        await lostRepayments(member, entries, changeable)
      ),
    })
  }
}
