import { hasHiddenAccounts } from '#services/access/account_access_service'
import { aroundPeriod, monthOf, monthRange, today } from '#utils/dates'
import {
  comparePeriods,
  compareTotals,
  periodContributions,
  seriesAndTotals,
} from '#services/ledger/report_service'
import { readPeriod } from '#validators/period'
import { readReportFilters } from '#validators/report'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

const CHART_MONTHS = 12

export default class ReportsController {
  async index(ctx: HttpContext) {
    const { request, inertia } = ctx
    const member = memberOf(ctx)
    const date = today()
    const now = monthOf(date)
    const { month, kind } = readReportFilters(request.qs(), now)

    // Any first and last day, or else a month
    const range = readPeriod(request.qs(), date)
    const period = range ?? monthRange(month)
    const { previous, next } = aroundPeriod(period, date)
    // The chart has whole months only, up to the one in which the period ends
    const lastMonth = monthOf(period.end) < now ? monthOf(period.end) : now
    const { series, totals } = await seriesAndTotals(
      member,
      { month: lastMonth, count: CHART_MONTHS },
      [period, previous]
    )

    return inertia.render('reports/index', {
      month: range ? null : month,
      currentMonth: now,
      today: date,
      period,
      previous,
      next,
      series,
      totals: compareTotals(totals[0], totals[1]),
      comparison: await comparePeriods(member, period, previous, kind),
      hasHiddenAccounts: await hasHiddenAccounts(member),
      contributions: await periodContributions(member, period),
    })
  }
}
