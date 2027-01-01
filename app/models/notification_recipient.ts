import User from '#models/user'
import Notification from '#models/notification'
import { NotificationRecipientSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/** One person's copy of a notification, and when they read it */
export default class NotificationRecipient extends NotificationRecipientSchema {
  @belongsTo(() => Notification)
  declare notification: BelongsTo<typeof Notification>

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
