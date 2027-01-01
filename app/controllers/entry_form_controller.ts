import { entryFormOptions } from '#services/ledger/entry_options_service'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * What the forms for entries, loans and scheduled costs offer. Asked for when one opens
 * ("inertia/components/fields/entry_choices.vue"), so that no page has to wait for it.
 */
export default class EntryFormController {
  async show(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'no-store')
    return entryFormOptions(memberOf(ctx))
  }
}
