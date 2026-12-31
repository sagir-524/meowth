import { Exception } from '@adonisjs/core/exceptions'
import { backWithToast } from '#utils/refusals'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Something was sent from a page of another household than the one that is open
 * now. It goes back to that page with the message.
 */
export default class StaleHouseholdException extends Exception {
  static status = 409
  static code = 'E_STALE_HOUSEHOLD'

  handle({ message }: this, ctx: HttpContext) {
    backWithToast(ctx, 'household', message)
  }
}
