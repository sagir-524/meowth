import User from '#models/user'
import { loginValidator } from '#validators/user'
import { throttleLogin } from '#services/login_throttle'
import { closeStreamsOf } from '#services/live_streams'
import { errors as authErrors } from '@adonisjs/auth'
import { errors as limiterErrors } from '@adonisjs/limiter'
import { errors as vineErrors } from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * An error shown inside the login form, above the fields.
 */
function formError(message: string) {
  return new vineErrors.E_VALIDATION_ERROR([{ field: 'form', message, rule: 'login' }])
}

export default class SessionController {
  async create({ inertia }: HttpContext) {
    return inertia.render('auth/login', {})
  }

  async store({ request, auth, response, session }: HttpContext) {
    const { email, password, remember } = await request.validateUsing(loginValidator)

    let user: User
    try {
      user = await throttleLogin(email, request.ip(), () => User.verifyCredentials(email, password))
    } catch (error) {
      if (error instanceof authErrors.E_INVALID_CREDENTIALS) {
        throw formError('Email or password is incorrect')
      }
      if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) {
        const minutes = Math.max(1, Math.ceil(error.response.availableIn / 60))
        const unit = minutes === 1 ? 'minute' : 'minutes'
        throw formError(`Too many attempts, try again in ${minutes} ${unit}`)
      }
      throw error
    }

    await auth.use('web').login(user, remember)
    // Lets a password reset find and end this session
    await session.tag(String(user.id))
    response.redirect().toRoute('dashboard')
  }

  async destroy({ auth, response, session }: HttpContext) {
    const { id } = auth.use('web').getUserOrFail()
    await session.untag(String(id))
    await auth.use('web').logout()
    closeStreamsOf(id)
    response.redirect().toRoute('session.create')
  }
}
