import ScheduledItemTransformer from '#transformers/scheduled_item_transformer'
import { today } from '#utils/dates'
import { formatWithSign } from '#shared/money'
import {
  createScheduledItem,
  deleteScheduledItem,
  listScheduledItems,
  markPaid,
  updateScheduledItem,
  type ScheduledItemInput,
} from '#services/planning/scheduled_item_service'
import { upcoming } from '#services/planning/upcoming_service'
import { scheduledItemValidator, scheduledPaymentValidator } from '#validators/scheduled_item'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext, HttpRequest } from '@adonisjs/core/http'
import { toastRefusal } from '#utils/refusals'

/** How far ahead the upcoming list looks */
const DAYS_AHEAD = 30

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
      upcoming: await upcoming(member, { days: DAYS_AHEAD, items }),
      days: DAYS_AHEAD,
      today: today(),
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const input = await readItem(request)

    const item = await createScheduledItem(input, memberOf(ctx))

    session.flash('success', `Added "${item.name}"`)
    response.redirect().toRoute('scheduled.index')
  }

  async update(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const input = await readItem(request)

    const item = await updateScheduledItem(params.id, input, memberOf(ctx))

    session.flash('success', `Saved "${item.name}"`)
    response.redirect().toRoute('scheduled.index')
  }

  /** A button without a form, so a refusal is shown as a toast */
  async destroy(ctx: HttpContext) {
    const { params, response, session } = ctx

    await toastRefusal(ctx, async () => {
      const item = await deleteScheduledItem(params.id, memberOf(ctx))
      session.flash('success', `Deleted "${item.name}"`)
    })

    response.redirect().toRoute('scheduled.index')
  }

  async pay(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const input = await request.validateUsing(scheduledPaymentValidator)

    const { alreadyPaid } = await markPaid(params.id, input, memberOf(ctx))

    session.flash(
      'success',
      alreadyPaid
        ? 'This was already recorded. No new expense was added'
        : `Added expense of ${formatWithSign(input.amount)}. Deleting it makes the cost due again`
    )
    response.redirect().toRoute('scheduled.index')
  }
}
