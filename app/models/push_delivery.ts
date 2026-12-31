import Notification from '#models/notification'
import PushSubscription from '#models/push_subscription'
import { PushDeliverySchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/** An alert that a device has yet to get. Written by app/services/alerts/push_delivery_service.ts. */
export default class PushDelivery extends PushDeliverySchema {
  @belongsTo(() => Notification)
  declare notification: BelongsTo<typeof Notification>

  @belongsTo(() => PushSubscription)
  declare pushSubscription: BelongsTo<typeof PushSubscription>
}
