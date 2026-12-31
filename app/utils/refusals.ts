import BusinessRuleException from '#exceptions/business_rule_exception'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * For a button without a form, which has no field to show a message next to: a refusal
 * is shown as a toast. False if there was one, for a page of its own to go to after it.
 */
export async function toastRefusal(
  { session }: HttpContext,
  act: () => Promise<void>
): Promise<boolean> {
  try {
    await act()
    return true
  } catch (error) {
    if (!(error instanceof BusinessRuleException)) throw error
    session.flash('error', error.message)
    return false
  }
}

/**
 * Goes back to the page that something was sent from, with a toast. The entry in
 * "inputErrorsBag" matters: Inertia takes empty errors for a success, so a form would
 * close and lose what was typed.
 */
export function backWithToast(
  { session, response }: HttpContext,
  field: string,
  message: string
): void {
  session.flash('error', message)
  session.flash('inputErrorsBag', { [field]: [message] })
  response.redirect().withQs().back()
}
