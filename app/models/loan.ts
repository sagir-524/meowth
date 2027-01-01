import LoanShare from '#models/loan_share'
import Transaction from '#models/transaction'
import Household from '#models/household'
import User from '#models/user'
import { LoanSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

/**
 * Money lent to or borrowed from "person". Written by app/services/loans/loan_service.ts,
 * along with its entries ("transactions.loan_id").
 */
export default class Loan extends LoanSchema {
  /** Whoever added it. They can have left the household, so load them "withFormer". */
  @belongsTo(() => User, { foreignKey: 'createdBy' })
  declare creator: BelongsTo<typeof User>

  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>

  /** Its opening entry, which one from before the app does not have, and its repayments */
  @hasMany(() => Transaction)
  declare transactions: HasMany<typeof Transaction>

  /** The members it is shared with by name */
  @hasMany(() => LoanShare)
  declare shares: HasMany<typeof LoanShare>
}
