import Household from '#models/household'
import app from '@adonisjs/core/services/app'
import { errors } from '@adonisjs/shield'
import { type HttpContext, ExceptionHandler } from '@adonisjs/core/http'
import type { StatusPageRange, StatusPageRenderer } from '@adonisjs/core/types/http'
import StoreUnavailableException from '#exceptions/store_unavailable_exception'
import { backWithToast } from '#utils/refusals'

export default class HttpExceptionHandler extends ExceptionHandler {
  /**
   * In debug mode, the exception handler will display verbose errors
   * with pretty printed stack traces.
   */
  protected debug = !app.inProduction

  /**
   * Status pages are used to display a custom HTML pages for certain error
   * codes. You might want to enable them in production only, but feel
   * free to enable them in development as well.
   */
  protected renderStatusPages = app.inProduction

  /**
   * Status pages is a collection of error code range and a callback
   * to return the HTML contents to send as a response.
   */
  protected statusPages: Record<StatusPageRange, StatusPageRenderer> = {
    '404': (_, { inertia }) => inertia.render('errors/not_found', {}),
    '500..599': (_, { inertia }) => inertia.render('errors/server_error', {}),
  }

  /** Logged where they happen, with only what may be in a log */
  protected ignoreCodes = [StoreUnavailableException.code]

  /**
   * The method is used for handling errors and returning
   * response to the client
   */
  async handle(error: unknown, ctx: HttpContext) {
    if (error instanceof errors.E_BAD_CSRF_TOKEN) {
      // The session ended while a page was open. The page we go back to brings a
      // new token, so the same form can be sent again.
      const message = 'This page was open for too long, so nothing was saved. Please try again.'
      return backWithToast(ctx, 'expired', message)
    }
    // They, or someone they named, left the household while this was being saved
    if ((error as { constraint?: string } | null)?.constraint === 'household_members_not_former') {
      const message =
        'Someone has just left this household, so nothing was saved. Reload the page and try again.'
      return backWithToast(ctx, 'household', message)
    }
    // The same for a request that was running while they deleted their login
    if ((error as { constraint?: string } | null)?.constraint === 'users_not_deleted') {
      return backWithToast(ctx, 'form', 'This login has been deleted, so nothing was saved.')
    }
    if (await this.isHouseholdGone(error, ctx)) {
      const message = 'This household has just been deleted, so nothing was saved.'
      return backWithToast(ctx, 'household', message)
    }

    return super.handle(error, ctx)
  }

  /**
   * The browser keeps what was typed, so it is not put in the session, where a
   * repeated password would be stored as it is.
   */
  async renderValidationErrorAsHTML(error: any, ctx: HttpContext) {
    if (!ctx.session) return super.renderValidationErrorAsHTML(error, ctx)

    ctx.session.flashValidationErrors(error, false)
    ctx.response.redirect('back', true)
  }

  /**
   * Whether PostgreSQL refused a row because its household was deleted while the
   * request was running. For any other missing row, that is a mistake of the app.
   */
  private async isHouseholdGone(error: unknown, { member }: HttpContext) {
    if ((error as { code?: string } | null)?.code !== '23503' || !member) return false
    return (await Household.find(member.householdId)) === null
  }

  /**
   * The method is used to report error to the logging service or
   * the a third party error monitoring service.
   *
   * @note You should not attempt to send a response from this method.
   */
  async report(error: unknown, ctx: HttpContext) {
    return super.report(error, ctx)
  }
}
