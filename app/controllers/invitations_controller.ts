import { finished } from 'node:stream/promises'
import { errors as vineErrors } from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'
import { memberOf } from '#middleware/household_middleware'
import {
  cancelInvitation,
  INVITATION_DAYS,
  InvitationError,
  invite,
  resendInvitation,
} from '#services/invitations'
import { formError, isTooMany, waitFor } from '#services/rate_limits'
import { emailValidator } from '#validators/user'

const tooMany = (error: Parameters<typeof waitFor>[0]) =>
  `Too many invitations were sent, try again ${waitFor(error)}`

/** What the owner of the open household does with its invitations */
export default class InvitationsController {
  /** The same answer, whether the address has an account or not */
  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const { email } = await request.validateUsing(emailValidator)

    try {
      await invite(email, memberOf(ctx), request.ip(), finished(response.response))
    } catch (error) {
      if (isTooMany(error)) throw formError(tooMany(error))
      if (!(error instanceof InvitationError)) throw error
      if (error.field !== 'email') throw formError(error.message)
      throw new vineErrors.E_VALIDATION_ERROR([
        { field: 'email', message: error.message, rule: 'invitation' },
      ])
    }

    session.flash('success', `Invited ${email}`)
    return response.redirect().toRoute('households.show')
  }

  async resend(ctx: HttpContext) {
    const { params, request, response } = ctx
    await this.#act(ctx, async () => {
      const { email } = await resendInvitation(
        Number(params.id),
        memberOf(ctx),
        request.ip(),
        finished(response.response)
      )
      return `Renewed the invitation of ${email} for ${INVITATION_DAYS} days`
    })
  }

  async cancel(ctx: HttpContext) {
    await this.#act(ctx, async () => {
      const { email } = await cancelInvitation(Number(ctx.params.id), memberOf(ctx))
      return `Cancelled the invitation of ${email}`
    })
  }

  /** A button without a form, so a refusal is shown as a toast */
  async #act({ response, session }: HttpContext, action: () => Promise<string>) {
    try {
      session.flash('success', await action())
    } catch (error) {
      if (isTooMany(error)) session.flash('error', tooMany(error))
      else if (error instanceof InvitationError) session.flash('error', error.message)
      else throw error
    }

    response.redirect().toRoute('households.show')
  }
}
