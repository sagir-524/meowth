import Category from '#models/category'
import { CategoryLimitSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/** A default limit of a category, from a month on. Written by app/services/planning/budget_service.ts. */
export default class CategoryLimit extends CategoryLimitSchema {
  @belongsTo(() => Category)
  declare category: BelongsTo<typeof Category>
}
