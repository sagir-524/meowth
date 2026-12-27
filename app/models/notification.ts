import User from '#models/user'
import { NotificationSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/**
 * An expense that reached a limit (app/services/limit_checks.ts), or a reminder
 * of a payment that is due (app/services/reminders.ts). "kind" says which
 * columns it has.
 */
export default class Notification extends NotificationSchema {
  @belongsTo(() => User, { foreignKey: 'createdBy' })
  declare creator: BelongsTo<typeof User>
}
