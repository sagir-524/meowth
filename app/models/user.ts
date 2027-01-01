import PushSubscription from '#models/push_subscription'
import SavingsTarget from '#models/savings_target'
import Account from '#models/account'
import HouseholdMember from '#models/household_member'
import Household from '#models/household'
import { UserSchema } from '#database/schema'
import hash from '@adonisjs/core/services/hash'
import { compose } from '@adonisjs/core/helpers'
import { withAuthFinder } from '@adonisjs/auth/mixins/lucid'
import { DbRememberMeTokensProvider } from '@adonisjs/auth/session'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

/** "displayName" in SQL, for a query that reads no models. Keep the two the same. */
export const displayNameSql = `coalesce(nullif(users.full_name, ''), users.email)`

export default class User extends compose(UserSchema, withAuthFinder(hash)) {
  static rememberMeTokens = DbRememberMeTokensProvider.forModel(User)

  /** The household they have open */
  @belongsTo(() => Household, { foreignKey: 'currentHouseholdId' })
  declare currentHousehold: BelongsTo<typeof Household>

  /** Also of households they have left, with "leftAt" */
  @hasMany(() => HouseholdMember)
  declare memberships: HasMany<typeof HouseholdMember>

  @hasMany(() => Account)
  declare accounts: HasMany<typeof Account>

  @hasMany(() => SavingsTarget)
  declare savingsTargets: HasMany<typeof SavingsTarget>

  @hasMany(() => PushSubscription)
  declare pushSubscriptions: HasMany<typeof PushSubscription>

  /**
   * Null in the database once they have deleted their login, and never before. Such a
   * person is only met where an old row names them, by "displayName", which is then
   * "Deleted person". They cannot be found by an address, locked with "lockPerson" or
   * signed in, so whatever starts from one of those can rely on this.
   */
  declare email: string

  /** What others see. Not everyone gives a name. */
  get displayName() {
    return this.fullName || this.email
  }

  get initials() {
    const [first, last] = this.fullName ? this.fullName.split(' ') : this.email.split('@')
    if (first && last) {
      return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
    }

    return `${first.slice(0, 2)}`.toUpperCase()
  }
}
