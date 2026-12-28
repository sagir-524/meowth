import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { isQuietRequest } from '#middleware/quiet_session_middleware'

/** All that someone can do who has not confirmed their email address, by route name */
export const OPEN_TO_UNVERIFIED = [
  'email_verification.show',
  'email_verification.resend',
  'email_verification.link',
  'email_verification.confirm',
  'email_verification.verify',
  // Also the way to confirm it, for someone who forgot the password
  'password_reset.create',
  'password_reset.store',
  'password_reset.link',
  'password_reset.edit',
  'password_reset.update',
  // Whoever has the link of an invitation got it by mail, which proves the address
  // as well. Without it, these tell and change nothing
  'invitation_answers.link',
  'invitation_answers.show',
  'invitation_answers.accept',
  'invitation_answers.decline',
  'session.destroy',
  // Whoever registered with a wrong address, or no longer wants to, can take it back
  'own_login.show',
  'own_login.destroy',
  'own_login.deleted',
  // Text that anyone can read
  'legal.terms',
  'legal.privacy',
]

/**
 * Keeps people who have not confirmed their address out of everything else. It
 * runs for every route, so a new one is closed to them unless it is listed.
 */
export default class VerifiedEmailMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const { auth, request, response, route, session } = ctx
    const { user } = auth.use('web')
    if (!user || user.emailVerifiedAt) return next()
    if (route?.name && OPEN_TO_UNVERIFIED.includes(route.name)) return next()

    // A script or a live stream has no use for a page
    if (isQuietRequest(ctx) || request.accepts(['html', 'json']) !== 'html') {
      return response.forbidden({
        errors: [{ message: 'Confirm your email address first', code: 'E_EMAIL_NOT_VERIFIED' }],
      })
    }

    session.reflash()
    return response.redirect().withQs(false).toRoute('email_verification.show')
  }
}
