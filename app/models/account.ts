import User from '#models/user'
import Transaction from '#models/transaction'
import { AccountSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

export default class Account extends AccountSchema {
  /**
   * The person whose cash this is. Only cash accounts can have one.
   */
  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  @hasMany(() => Transaction, { foreignKey: 'fromAccountId' })
  declare outgoing: HasMany<typeof Transaction>

  @hasMany(() => Transaction, { foreignKey: 'toAccountId' })
  declare incoming: HasMany<typeof Transaction>
}
