import NotificationRecipient from '#models/notification_recipient'
import LimitCheck from '#models/limit_check'
import Loan from '#models/loan'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import Category from '#models/category'
import Account from '#models/account'
import Household from '#models/household'
import User from '#models/user'
import Invitation from '#models/invitation'
import { NotificationSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

/**
 * An expense that reached a limit (app/services/planning/limit_check_service.ts), a reminder of a
 * payment that is due (app/services/planning/reminder_service.ts), something about an invitation
 * (app/services/alerts/invitation_alert_service.ts) or about a loan (app/services/loans/loan_alert_service.ts).
 * "kind" says which columns it has.
 */
export default class Notification extends NotificationSchema {
  @belongsTo(() => User, { foreignKey: 'createdBy' })
  declare creator: BelongsTo<typeof User>

  @belongsTo(() => Invitation)
  declare invitation: BelongsTo<typeof Invitation>

  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>

  @belongsTo(() => Account)
  declare account: BelongsTo<typeof Account>

  @belongsTo(() => Category)
  declare category: BelongsTo<typeof Category>

  @belongsTo(() => Transaction)
  declare transaction: BelongsTo<typeof Transaction>

  @belongsTo(() => ScheduledItem)
  declare scheduledItem: BelongsTo<typeof ScheduledItem>

  @belongsTo(() => Loan)
  declare loan: BelongsTo<typeof Loan>

  @belongsTo(() => LimitCheck)
  declare limitCheck: BelongsTo<typeof LimitCheck>

  @hasMany(() => NotificationRecipient)
  declare recipients: HasMany<typeof NotificationRecipient>
}
