import User from '#models/user'
import { loginValidator } from '#validators/user'
import { throttleLogin } from '#services/auth/login_throttle_service'
import { closeStreamsOf } from '#services/system/live_stream_service'
import { invitedAddress } from '#services/households/invitation_link_service'
import { formError, isTooMany, waitFor } from '#services/auth/rate_limit_service'
import { returnRoute, signIn } from '#services/auth/sign_in_service'
import { unsubscribeDevice } from '#services/alerts/push_subscription_service'
import { errors as authErrors } from '@adonisjs/auth'
import type { HttpContext } from '@adonisjs/core/http'

export default class SessionController {
  async create(ctx: HttpContext) {
    return ctx.inertia.render('auth/login', {
      confirmsEmail: returnRoute(ctx) === 'email_verification.confirm',
      invitedEmail: await invitedAddress(ctx),
    })
  }

  async store(ctx: HttpContext) {
    const { request, response } = ctx
    const { email, password, remember } = await request.validateUsing(loginValidator)

    let user: User
    try {
      user = await throttleLogin(email, request.ip(), () => User.verifyCredentials(email, password))
    } catch (error) {
      if (error instanceof authErrors.E_INVALID_CREDENTIALS) {
        throw formError('Email or password is incorrect')
      }
      if (isTooMany(error)) throw formError(`Too many attempts, try again ${waitFor(error)}`)
      throw error
    }

    const next = await signIn(ctx, user, { remember })
    response.redirect().toRoute(next)
  }

  async destroy(ctx: HttpContext) {
    const { auth, response, session } = ctx
    const { id } = auth.use('web').getUserOrFail()
    // First, so that push has stopped even if something below fails
    await unsubscribeDevice(ctx)
    await session.untag(String(id))
    await auth.use('web').logout()
    closeStreamsOf(id)
    response.redirect().toRoute('session.create')
  }
}
