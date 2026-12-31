import { Exception } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * The store of attached files did not answer, or refused. That says nothing about
 * any file. The reason is in the log already, without what may be secret in it.
 */
export default class StoreUnavailableException extends Exception {
  static status = 503
  static code = 'E_STORE_UNAVAILABLE'
  static message = 'Attached files are not available at the moment. Try again later'

  /** In development too, where any other error shows its details */
  async handle({ status, message }: this, { request, response, inertia }: HttpContext) {
    response.status(status)
    if (request.accepts(['html', 'json']) === 'json') return response.send({ message })
    return response.send(await inertia.render('errors/file_unavailable', {}))
  }
}
