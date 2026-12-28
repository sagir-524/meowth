import type { HttpContext } from '@adonisjs/core/http'
import { memberOf } from '#middleware/household_middleware'
import { HouseholdError } from '#services/households'
import { leaveHousehold, removeMember } from '#services/leaving'
import { passOnHousehold } from '#services/passing_on'

/** Who belongs to the open household, and who owns it. All are buttons without a form. */
export default class HouseholdMembersController {
  /** Another household of theirs is open after it, or none */
  async leave(ctx: HttpContext) {
    const { inertia, response, session } = ctx

    try {
      const { household, repeated } = await leaveHousehold(memberOf(ctx))
      session.flash(
        'success',
        repeated ? `You are no longer in "${household.name}"` : `You left "${household.name}"`
      )
      // The pages before this one are of a household that is no longer theirs
      inertia.clearHistory()
    } catch (error) {
      if (!(error instanceof HouseholdError)) throw error
      session.flash('error', error.message)
      return response.redirect().toRoute('households.show')
    }

    response.redirect().toRoute('dashboard')
  }

  async remove(ctx: HttpContext) {
    await this.#act(ctx, async () => {
      const { household, person } = await removeMember(Number(ctx.params.id), memberOf(ctx))
      return `Removed ${person.displayName} from "${household.name}"`
    })
  }

  async passOn(ctx: HttpContext) {
    await this.#act(ctx, async () => {
      const { household, person } = await passOnHousehold(Number(ctx.params.id), memberOf(ctx))
      return `Passed "${household.name}" on to ${person.displayName}`
    })
  }

  async #act({ response, session }: HttpContext, action: () => Promise<string>) {
    try {
      session.flash('success', await action())
    } catch (error) {
      if (!(error instanceof HouseholdError)) throw error
      session.flash('error', error.message)
    }

    response.redirect().toRoute('households.show')
  }
}
