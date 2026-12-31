import ScheduledItemTransformer from '#transformers/scheduled_item_transformer'
import { today } from '#utils/dates'
import { formatWithSign } from '#utils/money'
import {
  createScheduledItem,
  deleteScheduledItem,
  listScheduledItems,
  markPaid,
  ScheduledItemError,
  updateScheduledItem,
  type ScheduledItemInput,
} from '#services/scheduled_items'
import { upcoming } from '#services/upcoming'
import { scheduledItemValidator, scheduledPaymentValidator } from '#validators/scheduled_item'
import { errors as vineErrors } from '@vinejs/vine'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext, HttpRequest } from '@adonisjs/core/http'

/** How far ahead the upcoming list looks */
const DAYS_AHEAD = 30

/** For forms: shows a business rule error next to its field */
async function asFieldError<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (!(error instanceof ScheduledItemError)) throw error
    throw new vineErrors.E_VALIDATION_ERROR([
      { field: error.field, message: error.message, rule: 'scheduled' },
    ])
  }
}

async function readItem(request: HttpRequest): Promise<ScheduledItemInput> {
  const { accountId, nextDueOn, note, ...input } =
    await request.validateUsing(scheduledItemValidator)

  return {
    ...input,
    accountId: accountId ?? null,
    nextDueOn: nextDueOn ?? null,
    note: note ?? null,
  }
}

export default class ScheduledController {
  async index(ctx: HttpContext) {
    const { inertia } = ctx
    const member = memberOf(ctx)
    const items = await listScheduledItems(member)

    return inertia.render('scheduled/index', {
      items: ScheduledItemTransformer.transform(items),
      upcoming: await upcoming(member, { days: DAYS_AHEAD }),
      days: DAYS_AHEAD,
      today: today(),
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const input = await readItem(request)

    const item = await asFieldError(() => createScheduledItem(input, memberOf(ctx)))

    session.flash('success', `Added "${item.name}"`)
    response.redirect().toRoute('scheduled.index')
  }

  async update(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const input = await readItem(request)

    const item = await asFieldError(() => updateScheduledItem(params.id, input, memberOf(ctx)))

    session.flash('success', `Saved "${item.name}"`)
    response.redirect().toRoute('scheduled.index')
  }

  /** A button without a form, so a refusal is shown as a toast */
  async destroy(ctx: HttpContext) {
    const { params, response, session } = ctx
    try {
      const item = await deleteScheduledItem(params.id, memberOf(ctx))
      session.flash('success', `Deleted "${item.name}"`)
    } catch (error) {
      if (!(error instanceof ScheduledItemError)) throw error
      session.flash('error', error.message)
    }

    response.redirect().toRoute('scheduled.index')
  }

  async pay(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const input = await request.validateUsing(scheduledPaymentValidator)

    const { alreadyPaid } = await asFieldError(() => markPaid(params.id, input, memberOf(ctx)))

    session.flash(
      'success',
      alreadyPaid
        ? 'This was already recorded. No new expense was added'
        : `Added expense of ${formatWithSign(input.amount)}. Deleting it makes the cost due again`
    )
    response.redirect().toRoute('scheduled.index')
  }
}
