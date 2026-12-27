import type { HttpContext } from '@adonisjs/core/http'
import { sendVerification } from '#services/email_verification'
import { invitationLink, invitedAddress } from '#services/invitation_links'
import { formError, isTooMany, waitFor } from '#services/rate_limits'
import { signIn } from '#services/sign_in'
import { registerUser } from '#services/user_accounts'
import { registrationValidator } from '#validators/user'

export default class RegistrationController {
  async create(ctx: HttpContext) {
    return ctx.inertia.render('auth/register', { invitedEmail: await invitedAddress(ctx) })
  }

  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const input = await request.validateUsing(registrationValidator)

    try {
      const user = await registerUser(input, request.ip(), invitationLink(ctx))
      const next = await signIn(ctx, user)
      // The link of an invitation has proved the address
      if (user.emailVerifiedAt) return response.redirect().withQs(false).toRoute(next)

      try {
        await sendVerification(user, request.ip())
      } catch (error) {
        // The account is there by now, so they get in and can ask again
        if (!isTooMany(error)) throw error
        session.flash('warning', `No mail was sent yet. Ask for one ${waitFor(error)}.`)
      }
    } catch (error) {
      if (!isTooMany(error)) throw error
      throw formError(`Too many attempts, try again ${waitFor(error)}`)
    }

    response.redirect().toRoute('email_verification.show')
  }
}
