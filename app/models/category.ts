import ScheduledItem from '#models/scheduled_item'
import Budget from '#models/budget'
import CategoryLimit from '#models/category_limit'
import Household from '#models/household'
import Transaction from '#models/transaction'
import { CategorySchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

export default class Category extends CategorySchema {
  @belongsTo(() => Category, { foreignKey: 'parentId' })
  declare parent: BelongsTo<typeof Category>

  @hasMany(() => Category, { foreignKey: 'parentId' })
  declare children: HasMany<typeof Category>

  @hasMany(() => Transaction)
  declare transactions: HasMany<typeof Transaction>

  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>

  /** Its usual limits, each from a month on */
  @hasMany(() => CategoryLimit)
  declare limits: HasMany<typeof CategoryLimit>

  /** Its limits of single months */
  @hasMany(() => Budget)
  declare budgets: HasMany<typeof Budget>

  @hasMany(() => ScheduledItem)
  declare scheduledItems: HasMany<typeof ScheduledItem>
}

export type CategoryKind = Category['kind']
