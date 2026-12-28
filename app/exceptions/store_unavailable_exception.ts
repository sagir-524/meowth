import { Exception } from '@adonisjs/core/exceptions'

/**
 * The store of attached files did not answer, or refused. That says nothing about
 * any file. The reason is in the log already, without what may be secret in it.
 */
export class StoreUnavailableException extends Exception {
  static status = 503
  static code = 'E_STORE_UNAVAILABLE'
  static message = 'Attached files are not available at the moment. Try again later'
}
