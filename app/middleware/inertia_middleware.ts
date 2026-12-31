import type User from '#models/user'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { readThemePreference } from '#services/system/theme'
import { unreadCount } from '#services/alerts/notification_service'
import { pushKeys } from '#services/alerts/push_keys'
import { deviceState } from '#services/alerts/push_subscription_service'
import { entryFormOptions } from '#services/ledger/entry_options_service'
import { householdsOf } from '#services/households/household_service'
import { openMember } from '#middleware/household_middleware'
import HouseholdTransformer from '#transformers/household_transformer'
import UserTransformer from '#transformers/user_transformer'
import BaseInertiaMiddleware from '@adonisjs/inertia/inertia_middleware'

/**
 * Whether the browser can encrypt its history of pages, which makes opening
 * another household able to clear it. Browsers only do so over HTTPS and on
 * localhost, and Inertia shows an empty page if it is asked to anywhere else.
 */
function canEncrypt(request: HttpContext['request']) {
  return request.secure() || ['localhost', '127.0.0.1', '[::1]'].includes(request.hostname() ?? '')
}

export default class InertiaMiddleware extends BaseInertiaMiddleware {
  share(ctx: HttpContext) {
    /**
     * The share method is called everytime an Inertia page is rendered. In
     * certain cases, a page may get rendered before the session middleware
     * or the auth middleware are executed. For example: During a 404 request.
     *
     * In that case, we must always assume that HttpContext is not fully hydrated
     * with all the properties
     */
    const { auth, request } = ctx as Partial<HttpContext>

    const theme = readThemePreference(request)
    // Someone who has not confirmed their address gets nothing but their own name
    const signedIn = auth?.user?.emailVerifiedAt ? auth.user : undefined
    // Only looked up when a page needs it, and then once
    let member: ReturnType<typeof openMember> | undefined
    const open = (user: User) => (member ??= openMember(ctx, user))

    /**
     * Data shared with all Inertia pages. Make sure you are using
     * transformers for rich data-types like Models.
     */
    return {
      errors: ctx.inertia.always(this.getValidationErrors(ctx)),
      user: ctx.inertia.always(auth?.user ? UserTransformer.transform(auth.user) : undefined),
      preferences: ctx.inertia.always({ theme }),
      // The household this page shows, or null for someone without one. The browser
      // sends its id back with what it saves. Not "always": a partial reload
      // must not give a page the id of a household it does not show.
      householdId: signedIn
        ? async () => {
            const found = await open(signedIn)
            return found?.householdId ?? null
          }
        : undefined,
      // For the switcher
      households: signedIn
        ? async () => HouseholdTransformer.transform(await householdsOf(signedIn))
        : undefined,
      // What the "Add" form offers on every page. Only read when a page renders.
      entryForm: signedIn
        ? async () => {
            const found = await open(signedIn)
            return found && entryFormOptions(found)
          }
        : undefined,
      // The badge on the bell
      unreadNotifications: signedIn ? () => unreadCount(signedIn) : undefined,
      // Web push in this browser. No key means that it is not set up.
      push: signedIn
        ? async () => ({
            key: pushKeys()?.publicKey ?? null,
            device: await deviceState(ctx.request, signedIn),
          })
        : undefined,
    }
  }

  flash(ctx: HttpContext) {
    /**
     * Flash messages travel in the dedicated `flash` field of the page
     * object instead of props, and the client strips them from history
     * state so they never reappear when navigating back.
     */
    const { session } = ctx as Partial<HttpContext>

    const success: string | undefined = session?.flashMessages.get('success')
    const error: string | undefined = session?.flashMessages.get('error')
    const warning: string | undefined = session?.flashMessages.get('warning')

    return { success, error, warning }
  }

  async handle(ctx: HttpContext, next: NextFn) {
    await this.init(ctx)
    ctx.inertia.encryptHistory(canEncrypt(ctx.request))

    const output = await next()
    this.dispose(ctx)

    return output
  }
}

declare module '@adonisjs/inertia/types' {
  type MiddlewareSharedProps = InferSharedProps<InertiaMiddleware>
  export interface SharedProps extends MiddlewareSharedProps {}
}
