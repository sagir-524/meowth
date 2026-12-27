import { Exception } from '@adonisjs/core/exceptions'

/**
 * Something was sent from a page of another household than the one that is open
 * now. The handler goes back to that page with the message.
 */
export class StaleHouseholdException extends Exception {
  static status = 409
  static code = 'E_STALE_HOUSEHOLD'
}
