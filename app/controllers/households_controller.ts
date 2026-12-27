import { createHousehold, HouseholdError, switchHousehold } from '#services/households'
import { householdValidator } from '#validators/household'
import type { HttpContext } from '@adonisjs/core/http'

/** For anyone signed in: these work without a household */
export default class HouseholdsController {
  async create({ inertia }: HttpContext) {
    return inertia.render('households/create', {})
  }

  async store({ auth, request, response, session }: HttpContext) {
    const input = await request.validateUsing(householdValidator)
    const household = await createHousehold(input, auth.getUserOrFail())

    session.flash('success', `Created "${household.name}"`)
    response.redirect().toRoute('dashboard')
  }

  /** Always to the dashboard: the page they were on can be about the other household */
  async open({ auth, params, response, session }: HttpContext) {
    try {
      const household = await switchHousehold(Number(params.id), auth.getUserOrFail())
      session.flash('success', `Opened "${household.name}"`)
    } catch (error) {
      if (!(error instanceof HouseholdError)) throw error
      session.flash('error', error.message)
    }

    response.redirect().toRoute('dashboard')
  }
}
