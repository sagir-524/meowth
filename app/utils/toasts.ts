import type { HttpContext } from '@adonisjs/core/http'

/** Shows a warning as a toast of its own, beside the one that says it worked. Null shows none. */
export function toastWarning({ session }: Pick<HttpContext, 'session'>, warning: string | null) {
  if (warning) session.flash('warning', warning)
}
