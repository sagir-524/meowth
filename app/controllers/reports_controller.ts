import { hasHiddenAccounts } from '#services/account_access'
import { currentMonth } from '#services/dates'
import { compareMonths, compareTotals, contributions, monthSeries } from '#services/reports'
import { readReportFilters } from '#validators/report'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

const CHART_MONTHS = 12

export default class ReportsController {
  async index(ctx: HttpContext) {
    const { request, inertia } = ctx
    const member = memberOf(ctx)
    const now = currentMonth()
    const { month, kind } = readReportFilters(request.qs(), now)

    const series = await monthSeries(member, month, CHART_MONTHS)
    const [previous, current] = series.slice(-2)
    const comparison = await compareMonths(member, month, kind)

    return inertia.render('reports/index', {
      month,
      currentMonth: now,
      series,
      totals: compareTotals(current, previous),
      comparison,
      hasHiddenAccounts: await hasHiddenAccounts(member),
      contributions: await contributions(member, month),
    })
  }
}
