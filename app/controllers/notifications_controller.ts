import NotificationTransformer from '#transformers/notification_transformer'
import { listNotifications, markAllRead, markRead, unreadCount } from '#services/notifications'
import type { HttpContext } from '@adonisjs/core/http'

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
