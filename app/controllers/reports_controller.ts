import { currentMonth } from '#services/dates'
import { compareMonths, compareTotals, monthSeries } from '#services/reports'
import { readReportFilters } from '#validators/report'
import type { HttpContext } from '@adonisjs/core/http'

const CHART_MONTHS = 12

export default class ReportsController {
  async index({ request, inertia }: HttpContext) {
    const now = currentMonth()
    const { month, kind } = readReportFilters(request.qs(), now)

    const series = await monthSeries(month, CHART_MONTHS)
    const [previous, current] = series.slice(-2)
    const comparison = await compareMonths(month, kind)

    return inertia.render('reports/index', {
      month,
      currentMonth: now,
      series,
      totals: compareTotals(current, previous),
      comparison,
    })
  }
}
