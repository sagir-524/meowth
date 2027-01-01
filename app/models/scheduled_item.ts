import Household from '#models/household'
import User from '#models/user'
import Account from '#models/account'
import Category from '#models/category'
import ScheduledPayment from '#models/scheduled_payment'
import { ScheduledItemSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

/** A cost known in advance. Written by app/services/planning/scheduled_item_service.ts. */
export default class ScheduledItem extends ScheduledItemSchema {
  @belongsTo(() => Category)
  declare category: BelongsTo<typeof Category>

  /** The account it is usually paid from */
  @belongsTo(() => Account)
  declare account: BelongsTo<typeof Account>

  /** Null for a household cost */
  @belongsTo(() => User, { foreignKey: 'personalForId' })
  declare personalFor: BelongsTo<typeof User>

  @belongsTo(() => User, { foreignKey: 'createdBy' })
  declare creator: BelongsTo<typeof User>

  @hasMany(() => ScheduledPayment)
  declare payments: HasMany<typeof ScheduledPayment>

  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>
}
