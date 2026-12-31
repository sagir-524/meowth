import User from '#models/user'
import { LoanSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/**
 * Money lent to or borrowed from "person". Written by app/services/loans/loan_service.ts,
 * along with its entries ("transactions.loan_id").
 */
export default class Loan extends LoanSchema {
  /** Whoever added it. They can have left the household, so load them "withFormer". */
  @belongsTo(() => User, { foreignKey: 'createdBy' })
  declare creator: BelongsTo<typeof User>
}
