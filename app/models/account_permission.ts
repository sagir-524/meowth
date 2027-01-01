import Household from '#models/household'
import User from '#models/user'
import Account from '#models/account'
import { AccountPermissionSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/** Read and written only by app/services/access/ */
export default class AccountPermission extends AccountPermissionSchema {
  @belongsTo(() => Account)
  declare account: BelongsTo<typeof Account>

  /** Who owns the account and gave the rights */
  @belongsTo(() => User, { foreignKey: 'ownerId' })
  declare owner: BelongsTo<typeof User>

  /** Who was given them */
  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  /** The only household they count in */
  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>
}
