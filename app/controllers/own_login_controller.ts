import { errors as vineErrors } from '@vinejs/vine'
import { beforeDeletingLogin, deleteLogin, PasswordError } from '#services/deleting_login'
import { HouseholdError } from '#services/households'
import { unsubscribeDevice } from '#services/push_subscriptions'
import { formError, isTooMany, waitFor } from '#services/rate_limits'
import { deleteLoginValidator } from '#validators/login'
import type { HttpContext } from '@adonisjs/core/http'

const DONE = 'login_deleted'

const fieldError = (field: string, message: string) =>
  new vineErrors.E_VALIDATION_ERROR([{ field, message, rule: 'login' }])

/**
 * One's own login. For anyone signed in, with or without a household and a confirmed
 * address: whoever registered with a wrong address can delete that too.
 */
export default class OwnLoginController {
  /** What goes, what stays, and what is in the way */
  async show({ auth, inertia }: HttpContext) {
    return inertia.render('account/show', {
      deleting: await beforeDeletingLogin(auth.getUserOrFail()),
    })
  }

  async destroy(ctx: HttpContext) {
    const { auth, inertia, request, response, session } = ctx
    const { password } = await request.validateUsing(deleteLoginValidator)

    try {
      await deleteLogin(auth.getUserOrFail(), password, request.ip())
    } catch (error) {
      if (error instanceof PasswordError) throw fieldError('password', error.message)
      if (error instanceof HouseholdError) throw fieldError('household', error.message)
      if (isTooMany(error)) throw formError(`Too many attempts, try again ${waitFor(error)}`)
      throw error
    }

    await unsubscribeDevice(ctx)
    await auth.use('web').logout()
    // Also what links from mails have left in it
    session.clear()
    session.regenerate()
    session.flash(DONE, true)
    // The pages before this one must not come back with the browser's button
    inertia.clearHistory()
    response.redirect().toRoute('own_login.deleted')
  }

  /** Says that it is done, once. For anyone else there is nothing to say. */
  async deleted({ inertia, response, session }: HttpContext) {
    if (!session.flashMessages.has(DONE)) return response.redirect().toRoute('home')

    return inertia.render('account/deleted', {})
  }
}
