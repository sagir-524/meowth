import Household from '#models/household'
import User from '#models/user'
import Loan from '#models/loan'
import { LoanShareSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/**
 * A loan that is shared with a member by name. Written only by
 * app/services/loans/loan_sharing_service.ts. Who may see and manage a loan is decided in
 * app/services/access/visibility_service.ts.
 */
export default class LoanShare extends LoanShareSchema {
  @belongsTo(() => Loan)
  declare loan: BelongsTo<typeof Loan>

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>
}
