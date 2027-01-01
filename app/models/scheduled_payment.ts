import Household from '#models/household'
import ScheduledItem from '#models/scheduled_item'
import Transaction from '#models/transaction'
import { ScheduledPaymentSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/**
 * One due date of a scheduled item and the expense that paid it. Without an
 * expense, it was deleted and the date is unpaid again.
 */
export default class ScheduledPayment extends ScheduledPaymentSchema {
  @belongsTo(() => Transaction)
  declare transaction: BelongsTo<typeof Transaction>

  @belongsTo(() => ScheduledItem)
  declare scheduledItem: BelongsTo<typeof ScheduledItem>

  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>
}
