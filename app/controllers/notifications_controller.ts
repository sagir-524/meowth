import NotificationTransformer from '#transformers/notification_transformer'
import {
  findNotification,
  listNotifications,
  markAllRead,
  markRead,
  unreadCount,
} from '#services/alerts/notification_service'
import { findMember, switchHousehold } from '#services/households/household_service'
import type Notification from '#models/notification'
import type { HttpContext } from '@adonisjs/core/http'
import { toastRefusal } from '#utils/refusals'

export default class NotificationsController {
  /** Looking at the list marks nothing as read */
  async index({ auth, request, inertia }: HttpContext) {
    const page = Number(request.qs().page)
    const { items, pagination } = await listNotifications(
      auth.getUserOrFail(),
      Number.isSafeInteger(page) ? page : 1
    )

    return inertia.render('notifications/index', {
      notifications: NotificationTransformer.transform(items),
      pagination,
    })
  }

  /** For screens to refresh the badge, without loading a page */
  async unread({ auth, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    return { unread: await unreadCount(auth.use('web').user!) }
  }

  /**
   * Goes to what a notification is about, in its household. Where that is comes
   * from the notification alone, never from the browser.
   */
  async open(ctx: HttpContext) {
    const { auth, params, response, session } = ctx
    const user = auth.getUserOrFail()
    const notification = await findNotification(user, Number(params.id))
    const target = notification && targetOf(notification)
    if (!target) {
      session.flash('error', 'What this notification is about no longer exists')
      return response.redirect().toRoute('notifications.index')
    }

    const { householdId } = notification
    const open = await findMember(user)
    if (householdId !== null && householdId !== open?.householdId) {
      const opened = await toastRefusal(ctx, async () => {
        const household = await switchHousehold(householdId, user)
        session.flash('success', `Opened "${household.name}"`)
      })
      if (!opened) return response.redirect().toRoute('notifications.index')
    }

    const redirect = response.redirect().withQs(false).withQs(target.query)
    if (target.route === 'loans.show') redirect.toRoute(target.route, target.params)
    else redirect.toRoute(target.route)
  }

  async markRead({ auth, params, response }: HttpContext) {
    await markRead(auth.getUserOrFail(), Number(params.id))
    response.redirect().withQs().back()
  }

  async markAllRead({ auth, response, session }: HttpContext) {
    await markAllRead(auth.getUserOrFail())
    session.flash('success', 'All notifications marked as read')
    response.redirect().withQs().back()
  }
}

/** The page that shows what a notification is about, or null if that is gone */
function targetOf(notification: Notification) {
  const { kind, categoryId, month, scheduledItemId, accountId, loanId } = notification
  if ((kind === 'loan_shared' || kind === 'loan_repaid') && loanId !== null) {
    return { route: 'loans.show', params: { id: loanId }, query: {} } as const
  }
  if (kind === 'limit' && categoryId !== null) {
    return { route: 'transactions.index', query: { category: categoryId, month } } as const
  }
  if (kind === 'cost_due' && scheduledItemId !== null) {
    return { route: 'scheduled.index', query: {} } as const
  }
  if (kind === 'card_due' && accountId !== null) {
    return { route: 'accounts.index', query: {} } as const
  }
  // Answered on the list itself, as they do not belong to the household yet
  if (kind === 'invited') return { route: 'notifications.index', query: {} } as const
  if (kind === 'invite_accepted' || kind === 'invite_declined') {
    return { route: 'households.show', query: {} } as const
  }
  return null
}
