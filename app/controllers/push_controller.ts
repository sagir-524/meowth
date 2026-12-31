import { pushKeys } from '#services/alerts/push_keys'
import { sendTestPush } from '#services/alerts/push_delivery_service'
import {
  currentSubscription,
  deviceState,
  subscribeDevice,
  unsubscribeDevice,
} from '#services/alerts/push_subscription_service'
import { pushSubscriptionValidator } from '#validators/push'
import type { HttpContext } from '@adonisjs/core/http'

/** Web push for the browser that asks. Called by scripts, so most answers are not pages. */
export default class PushController {
  /**
   * For the service worker, which cannot read the page or its CSRF cookie. No key
   * where push is meant to be off, so that it does not turn it on again.
   */
  async key({ auth, request, response }: HttpContext) {
    const device = await deviceState(request, auth.getUserOrFail())

    response.header('Cache-Control', 'no-store')
    return {
      key: device === 'off' ? null : (pushKeys()?.publicKey ?? null),
      csrfToken: request.csrfToken,
    }
  }

  async store(ctx: HttpContext) {
    const subscription = await ctx.request.validateUsing(pushSubscriptionValidator)
    await subscribeDevice(ctx, ctx.auth.getUserOrFail(), subscription)

    return ctx.response.noContent()
  }

  async destroy(ctx: HttpContext) {
    await unsubscribeDevice(ctx)

    return ctx.response.noContent()
  }

  async test({ auth, request, response, session }: HttpContext) {
    const subscription = await currentSubscription(request, auth.getUserOrFail())
    const outcome = subscription ? await sendTestPush(subscription) : 'gone'

    if (outcome === 'sent') {
      session.flash('success', 'Test sent. It should appear in a few seconds')
    } else if (outcome === 'gone') {
      session.flash('error', 'This device was no longer registered. Try again in a moment')
    } else {
      session.flash('error', 'The test could not be sent. Try again in a minute')
    }
    return response.redirect().withQs().back()
  }
}
