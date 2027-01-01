import Invitation from '#models/invitation'
import ScheduledItem from '#models/scheduled_item'
import Loan from '#models/loan'
import Transaction from '#models/transaction'
import Category from '#models/category'
import HouseholdMember from '#models/household_member'
import User from '#models/user'
import { HouseholdSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

export default class Household extends HouseholdSchema {
  @belongsTo(() => User, { foreignKey: 'ownerId' })
  declare owner: BelongsTo<typeof User>

  /**
   * Also of people who have left, with "leftAt". Read the members through
   * app/services/members/household_member_service.ts, which leaves those out.
   */
  @hasMany(() => HouseholdMember)
  declare memberships: HasMany<typeof HouseholdMember>

  @hasMany(() => Category)
  declare categories: HasMany<typeof Category>

  @hasMany(() => Transaction)
  declare transactions: HasMany<typeof Transaction>

  @hasMany(() => Loan)
  declare loans: HasMany<typeof Loan>

  @hasMany(() => ScheduledItem)
  declare scheduledItems: HasMany<typeof ScheduledItem>

  @hasMany(() => Invitation)
  declare invitations: HasMany<typeof Invitation>
}
