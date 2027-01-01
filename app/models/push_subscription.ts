import PushDelivery from '#models/push_delivery'
import User from '#models/user'
import { PushSubscriptionSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'

/** One browser that gets web push. Written by app/services/alerts/push_subscription_service.ts. */
export default class PushSubscription extends PushSubscriptionSchema {
  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  @hasMany(() => PushDelivery)
  declare deliveries: HasMany<typeof PushDelivery>
}
