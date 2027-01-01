import ScheduledPayment from '#models/scheduled_payment'
import Household from '#models/household'
import User from '#models/user'
import Loan from '#models/loan'
import Account from '#models/account'
import Category from '#models/category'
import Attachment from '#models/attachment'
import { TransactionSchema } from '#database/schema'
import { belongsTo, hasMany, hasOne } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany, HasOne } from '@adonisjs/lucid/types/relations'

/**
 * One ledger entry. Money leaves "fromAccount" and arrives in "toAccount".
 */
export default class Transaction extends TransactionSchema {
  @belongsTo(() => Account, { foreignKey: 'fromAccountId' })
  declare fromAccount: BelongsTo<typeof Account>

  @belongsTo(() => Account, { foreignKey: 'toAccountId' })
  declare toAccount: BelongsTo<typeof Account>

  @belongsTo(() => Category)
  declare category: BelongsTo<typeof Category>

  @belongsTo(() => Loan)
  declare loan: BelongsTo<typeof Loan>

  /** Null for a household cost */
  @belongsTo(() => User, { foreignKey: 'personalForId' })
  declare personalFor: BelongsTo<typeof User>

  @belongsTo(() => User, { foreignKey: 'createdBy' })
  declare creator: BelongsTo<typeof User>

  @hasMany(() => Attachment)
  declare attachments: HasMany<typeof Attachment>

  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>

  /** The due date that it paid, if it is of a scheduled cost */
  @hasOne(() => ScheduledPayment)
  declare scheduledPayment: HasOne<typeof ScheduledPayment>
}
