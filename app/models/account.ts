import ScheduledItem from '#models/scheduled_item'
import AccountPermission from '#models/account_permission'
import User from '#models/user'
import Transaction from '#models/transaction'
import { AccountSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

export default class Account extends AccountSchema {
  /** The owner: the only one who can change the account itself */
  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  @hasMany(() => Transaction, { foreignKey: 'fromAccountId' })
  declare outgoing: HasMany<typeof Transaction>

  @hasMany(() => Transaction, { foreignKey: 'toAccountId' })
  declare incoming: HasMany<typeof Transaction>

  /**
   * What others were given on it, in all households. Only the owner may know: read them
   * through app/services/access/.
   */
  @hasMany(() => AccountPermission)
  declare permissions: HasMany<typeof AccountPermission>

  @hasMany(() => ScheduledItem)
  declare scheduledItems: HasMany<typeof ScheduledItem>
}
