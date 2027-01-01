import User from '#models/user'
import { SavingsTargetSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/** A person's savings target, from a month on. Written by app/services/planning/budget_service.ts. */
export default class SavingsTarget extends SavingsTargetSchema {
  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
