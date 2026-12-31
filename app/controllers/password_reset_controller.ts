import { finished } from 'node:stream/promises'
import type { HttpContext } from '@adonisjs/core/http'
import { hashToken } from '#services/auth/email_token_service'
import { forgetFailedLogins } from '#services/auth/login_throttle_service'
import {
  requestPasswordReset,
  resetAddress,
  resetPasswordWithLink,
} from '#services/auth/password_reset_service'
import { unsubscribeDevice } from '#services/alerts/push_subscription_service'
import { formError, isTooMany, waitFor } from '#services/auth/rate_limit_service'
import { emailValidator, newPasswordValidator } from '#validators/user'

/** The hash of the token in the link that this browser opened last */
const LINK = 'reset_password_link'
/** Set once, after a link was asked for */
const SENT = 'reset_requested'

/**
 * A forgotten password. These pages work signed in as well as signed out: what
 * counts is the link, and whoever has it got it by mail. As with confirming an
 * address, the address with the token shows no page.
 */
export default class PasswordResetController {
  /** Asks for the email address */
  async create({ inertia, session }: HttpContext) {
    return inertia.render('auth/forgot_password', {
      sent: session.flashMessages.get(SENT) === true,
    })
  }

  /** The same answer, whether the address has an account or not */
  async store({ request, response, session }: HttpContext) {
    const { email } = await request.validateUsing(emailValidator)

    try {
      await requestPasswordReset(email, request.ip(), finished(response.response))
    } catch (error) {
      if (!isTooMany(error)) throw error
      throw formError(`Too many links were asked for, try again ${waitFor(error)}`)
    }

    session.flash(SENT, true)
    return response.redirect().withQs(false).toRoute('password_reset.create')
  }

  /** The address in the mail. Mail scanners open it too, so it changes nothing. */
  async link({ request, response, session }: HttpContext) {
    const { token } = request.qs()
    session.put(LINK, hashToken(typeof token === 'string' ? token : ''))

    response.header('Referrer-Policy', 'no-referrer')
    response.header('Cache-Control', 'no-store')
    // Redirects carry the query on unless told not to
    return response.redirect().withQs(false).toRoute('password_reset.edit')
  }

  /** The form for the new password, or that the link does not work */
  async edit({ inertia, response, session }: HttpContext) {
    response.header('Cache-Control', 'no-store')

    return inertia.render('auth/reset_password', {
      email: await resetAddress(session.get(LINK, '')),
    })
  }

  async update(ctx: HttpContext) {
    const { auth, request, response, session } = ctx
    const data = await request.validateUsing(newPasswordValidator)

    let person
    try {
      person = await resetPasswordWithLink(session.get(LINK, ''), data, request.ip())
    } catch (error) {
      if (!isTooMany(error)) throw error
      throw formError(`Too many attempts, try again ${waitFor(error)}`)
    }
    // Back to the page, which says that the link does not work
    if (!person) return response.redirect().withQs(false).toRoute('password_reset.edit')

    session.forget(LINK)
    await forgetFailedLogins(person.email, request.ip())

    const signedIn = auth.use('web').user
    if (signedIn && signedIn.id !== person.id) {
      // Their own session has nothing to do with it, so it stays
      session.flash(
        'success',
        `The password of ${person.email} was changed. You are still signed in as ${signedIn.email}.`
      )
      return response.redirect().withQs(false).toRoute('dashboard')
    }
    if (signedIn) {
      await unsubscribeDevice(ctx)
      await auth.use('web').logout()
      // The old session is destroyed, so the message below needs a new one
      session.regenerate()
    }

    session.flash('success', 'Your password was changed. Sign in with the new one.')
    return response.redirect().withQs(false).toRoute('session.create')
  }
}
