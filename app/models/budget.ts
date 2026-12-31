import Category from '#models/category'
import { BudgetSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/** The limit of a category in one month, instead of its default. Written by app/services/planning/budget_service.ts. */
export default class Budget extends BudgetSchema {
  @belongsTo(() => Category)
  declare category: BelongsTo<typeof Category>
}
