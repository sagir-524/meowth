import { hasHiddenAccounts } from '#services/access/account_access_service'
import { monthOf, monthRange, nextPeriod, previousMonth, previousPeriod, today } from '#utils/dates'
import {
  comparePeriods,
  compareTotals,
  monthSeries,
  periodContributions,
  periodTotals,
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
    const previous = range ? previousPeriod(range) : monthRange(previousMonth(month))
    const next = nextPeriod(period)
    // The chart has whole months only, up to the one in which the period ends
    const lastMonth = monthOf(period.end) < now ? monthOf(period.end) : now

    return inertia.render('reports/index', {
      month: range ? null : month,
      currentMonth: now,
      today: date,
      period,
      previous,
      // Nothing can have been entered in one that has not started
      next: next.start > date ? null : next,
      series: await monthSeries(member, lastMonth, CHART_MONTHS),
      totals: compareTotals(
        await periodTotals(member, period),
        await periodTotals(member, previous)
      ),
      comparison: await comparePeriods(member, period, previous, kind),
      hasHiddenAccounts: await hasHiddenAccounts(member),
      contributions: await periodContributions(member, period),
    })
  }
}
