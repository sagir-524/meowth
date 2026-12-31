import type { HttpContext } from '@adonisjs/core/http'
import { memberOf } from '#middleware/household_middleware'
import { leaveHousehold, removeMember } from '#services/households/leaving_service'
import { passOnHousehold } from '#services/households/passing_on_service'
import { toastRefusal } from '#utils/refusals'

/** Who belongs to the open household, and who owns it. All are buttons without a form. */
export default class HouseholdMembersController {
  /** Another household of theirs is open after it, or none */
  async leave(ctx: HttpContext) {
    const { inertia, response, session } = ctx

    const left = await toastRefusal(ctx, async () => {
      const { household, repeated } = await leaveHousehold(memberOf(ctx))
      session.flash(
        'success',
        repeated ? `You are no longer in "${household.name}"` : `You left "${household.name}"`
      )
      // The pages before this one are of a household that is no longer theirs
      inertia.clearHistory()
    })

    response.redirect().toRoute(left ? 'dashboard' : 'households.show')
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

  async #act(ctx: HttpContext, action: () => Promise<string>) {
    const { response, session } = ctx
    await toastRefusal(ctx, async () => session.flash('success', await action()))

    response.redirect().toRoute('households.show')
  }
}
