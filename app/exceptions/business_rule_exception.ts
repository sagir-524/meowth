import { Exception } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Input that breaks a rule of the app. Each area has its own, in this folder. The
 * message is always written for people, and "field" says which input it belongs next to.
 *
 * A form needs nothing for it: thrown from a controller, it goes back to the form by
 * itself. A button without a form catches it with "toastRefusal" (app/utils/refusals.ts).
 */
export default abstract class BusinessRuleException<
  Field extends string = string,
> extends Exception {
  static status = 422
  static code = 'E_BUSINESS_RULE'

  constructor(
    readonly field: Field,
    message: string
  ) {
    super(message)
  }

  /** The same answers as for a validation error */
  handle({ field, message, status }: this, { request, response, session }: HttpContext) {
    if (request.accepts(['html', 'json']) === 'json') {
      return response.status(status).send({ errors: [{ message, rule: 'businessRule', field }] })
    }

    session.flash('inputErrorsBag', { [field]: [message] })
    response.redirect('back', true)
  }
}
