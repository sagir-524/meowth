import User from '#models/user'
import Invitation from '#models/invitation'
import { NotificationSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/**
 * An expense that reached a limit (app/services/planning/limit_check_service.ts), a reminder of a
 * payment that is due (app/services/planning/reminder_service.ts), something about an invitation
 * (app/services/households/invitation_alert_service.ts) or about a loan (app/services/loans/loan_alert_service.ts).
 * "kind" says which columns it has.
 */
export default class Notification extends NotificationSchema {
  @belongsTo(() => User, { foreignKey: 'createdBy' })
  declare creator: BelongsTo<typeof User>

  @belongsTo(() => Invitation)
  declare invitation: BelongsTo<typeof Invitation>
}
