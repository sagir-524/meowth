import Transaction from '#models/transaction'
import { LimitCheckSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/** A changed expense whose limits must be checked. Written by app/services/ledger/limit_check_queue_service.ts. */
export default class LimitCheck extends LimitCheckSchema {
  @belongsTo(() => Transaction)
  declare transaction: BelongsTo<typeof Transaction>
}
