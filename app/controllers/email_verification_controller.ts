import type { HttpContext } from '@adonisjs/core/http'
import { hashToken, ownerOfToken } from '#services/auth/email_token_service'
import { sendVerification, verifyEmail } from '#services/auth/email_verification_service'
import { formError, isTooMany, waitFor } from '#services/auth/rate_limit_service'
import { returnAfterSignIn } from '#services/auth/sign_in_service'

/** The hash of the token in the link that this browser opened last */
const LINK = 'verify_email_link'

/**
 * Confirming an email address. The link in the mail only leaves its token's hash
 * in the session, and goes on to a page with a button. So the address with the
 * token shows no page: it gets into no history of Inertia's and to no other site.
 */
export default class EmailVerificationController {
  /** Says where the mail went */
  async show({ auth, inertia, response }: HttpContext) {
    if (auth.getUserOrFail().emailVerifiedAt) return response.redirect().toRoute('dashboard')

    return inertia.render('auth/verify_email', {})
  }

  async resend({ auth, request, response, session }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.emailVerifiedAt) return response.redirect().toRoute('dashboard')

    try {
      await sendVerification(user, request.ip())
    } catch (error) {
      if (!isTooMany(error)) throw error
      throw formError(`Too many mails were asked for, try again ${waitFor(error)}`)
    }

    session.flash('success', 'A new link is on its way')
    return response.redirect().toRoute('email_verification.show')
  }

  /** The address in the mail. Mail scanners open it too, so it changes nothing. */
  async link({ request, response, session }: HttpContext) {
    const { token } = request.qs()
    session.put(LINK, hashToken(typeof token === 'string' ? token : ''))

    response.header('Referrer-Policy', 'no-referrer')
    response.header('Cache-Control', 'no-store')
    // Redirects carry the query on unless told not to
    return response.redirect().withQs(false).toRoute('email_verification.confirm')
  }

  /** The page with the button, for the person whose link it is */
  async confirm(ctx: HttpContext) {
    const { auth, inertia, response, session } = ctx
    response.header('Cache-Control', 'no-store')
    const hash: string | null = session.get(LINK, null)

    if (!auth.user) {
      if (hash) returnAfterSignIn(ctx, 'email_verification.confirm')
      return response.redirect().withQs(false).toRoute('session.create')
    }

    const owner = hash && (await ownerOfToken(hash, 'verify_email'))
    if (owner && owner !== auth.user.id) {
      // They can log out and in again as the other person
      returnAfterSignIn(ctx, 'email_verification.confirm')
      return inertia.render('auth/confirm_email', { state: 'someone_else' as const })
    }
    if (auth.user.emailVerifiedAt) return response.redirect().withQs(false).toRoute('dashboard')
    if (!hash) return response.redirect().withQs(false).toRoute('email_verification.show')

    return inertia.render('auth/confirm_email', {
      state: owner ? ('ready' as const) : ('invalid' as const),
    })
  }

  async verify({ auth, response, session }: HttpContext) {
    const user = auth.getUserOrFail()
    const verified = await verifyEmail(user, session.get(LINK, ''))
    // Back to the page, which says what is wrong, or goes on if another tab was faster
    if (!verified) return response.redirect().toRoute('email_verification.confirm')

    session.forget(LINK)
    session.flash('success', 'Your email address is confirmed')
    return response.redirect().toRoute('dashboard')
  }
}
