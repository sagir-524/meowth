import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { readThemePreference } from '#services/theme'
import { unreadCount } from '#services/notifications'
import { pushKeys } from '#services/push_keys'
import { deviceState } from '#services/push_subscriptions'
import { entryFormOptions } from '#services/transactions'
import UserTransformer from '#transformers/user_transformer'
import BaseInertiaMiddleware from '@adonisjs/inertia/inertia_middleware'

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
    const signedIn = auth?.user

    /**
     * Data shared with all Inertia pages. Make sure you are using
     * transformers for rich data-types like Models.
     */
    return {
      errors: ctx.inertia.always(this.getValidationErrors(ctx)),
      user: ctx.inertia.always(auth?.user ? UserTransformer.transform(auth.user) : undefined),
      preferences: ctx.inertia.always({ theme }),
      // What the "Add" form offers on every page. Only read when a page renders.
      entryForm: signedIn ? () => entryFormOptions(signedIn.id) : undefined,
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

    const output = await next()
    this.dispose(ctx)

    return output
  }
}

declare module '@adonisjs/inertia/types' {
  type MiddlewareSharedProps = InferSharedProps<InertiaMiddleware>
  export interface SharedProps extends MiddlewareSharedProps {}
}
