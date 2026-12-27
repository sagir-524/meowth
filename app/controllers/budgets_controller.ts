import {
  BudgetError,
  budgetOverview,
  clearMonthLimit,
  setMonthLimit,
  setDefaultLimit,
  setSavingsTarget,
  type BudgetOverview,
} from '#services/budgets'
import { categoryOverview } from '#services/categories'
import { currentMonth } from '#services/dates'
import {
  lastBudgetMonth,
  limitValidator,
  readBudgetMonth,
  savingsValidator,
} from '#validators/budget'
import { errors as vineErrors } from '@vinejs/vine'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

function fieldError(field: string, message: string) {
  return new vineErrors.E_VALIDATION_ERROR([{ field, message, rule: 'budget' }])
}

/** For forms: shows a business rule error next to its field */
async function asFieldError<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (error instanceof BudgetError) throw fieldError(error.field, error.message)
    throw error
  }
}

/** Every category's usual limit, from a month's overview */
function usualLimits(overview: BudgetOverview) {
  return Object.fromEntries(
    overview.categories
      .flatMap((category) => [category, ...category.subcategories])
      .map((category) => [category.categoryId, category.defaultLimit])
  )
}

export default class BudgetsController {
  async index(ctx: HttpContext) {
    const { request, inertia } = ctx
    const member = memberOf(ctx)
    const now = currentMonth()
    const month = readBudgetMonth(request.qs(), now)

    const overview = await budgetOverview(member, month)
    // A usual limit and a savings target always start this month, so the forms use its values
    const current = month === now ? overview : await budgetOverview(member, now)
    const categories = await categoryOverview(member)
    const hasCustom = categories.some(
      ({ category }) =>
        category.systemKey === null && category.kind === 'expense' && category.archivedAt === null
    )

    return inertia.render('budgets/index', {
      month,
      currentMonth: now,
      lastMonth: lastBudgetMonth(now),
      overview,
      usualLimits: usualLimits(current),
      /** The target a change starts from: this month's, whichever month is viewed */
      currentTarget: current.savings.target,
      hasCustom,
    })
  }

  /** The limit form: a usual limit from this month on, or one month only */
  async updateLimit(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    const { scope, month, amount } = await request.validateUsing(limitValidator)

    await asFieldError(() =>
      scope === 'every'
        ? setDefaultLimit(member, params.id, amount)
        : setMonthLimit(member, params.id, month, amount)
    )

    session.flash('success', 'Limit saved')
    response.redirect().withQs().back()
  }

  /** Removes the usual limit from this month on. Earlier months keep theirs. */
  async removeUsualLimit(ctx: HttpContext) {
    await this.#act(ctx, 'Usual limit removed from the current month on', (id) =>
      setDefaultLimit(memberOf(ctx), id, null)
    )
  }

  async noLimitThisMonth(ctx: HttpContext) {
    await this.#act(ctx, 'No limit for that month', (id, month) =>
      setMonthLimit(memberOf(ctx), id, month, null)
    )
  }

  async useUsualLimit(ctx: HttpContext) {
    await this.#act(ctx, 'That month uses the usual limit', (id, month) =>
      clearMonthLimit(memberOf(ctx), id, month)
    )
  }

  async updateSavings(ctx: HttpContext) {
    const { request, response, session } = ctx
    const { amount } = await request.validateUsing(savingsValidator)

    await asFieldError(() => setSavingsTarget(memberOf(ctx), amount))

    session.flash('success', 'Savings target saved')
    response.redirect().withQs().back()
  }

  async removeSavings(ctx: HttpContext) {
    const { response, session } = ctx
    await setSavingsTarget(memberOf(ctx), null)

    session.flash('success', 'Savings target removed')
    response.redirect().withQs().back()
  }

  /** A button without a form, so a refusal is shown as a toast */
  async #act(ctx: HttpContext, done: string, write: (id: number, month: string) => Promise<void>) {
    const { params, response, session } = ctx

    try {
      await write(params.id, params.month)
      session.flash('success', done)
    } catch (error) {
      if (!(error instanceof BudgetError)) throw error
      session.flash('error', error.message)
    }

    response.redirect().withQs().back()
  }
}
