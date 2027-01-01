import User from '#models/user'
import { EmailTokenSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/** A link sent by email. Written by app/services/auth/email_token_service.ts. */
export default class EmailToken extends EmailTokenSchema {
  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
