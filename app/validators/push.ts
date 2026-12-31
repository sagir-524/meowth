import vine, { SimpleMessagesProvider } from '@vinejs/vine'
import { ECDH } from 'node:crypto'
import { isPushService } from '#services/alerts/push_subscription_service'

const pushService = vine.createRule((value, _, field) => {
  if (typeof value === 'string' && !isPushService(value)) {
    field.report('This browser uses a push service that is not supported', 'pushService', field)
  }
})

/** The browser's public key: a point on the P-256 curve */
const publicKey = vine.createRule((value, _, field) => {
  if (typeof value !== 'string') return
  try {
    const key = Buffer.from(value, 'base64url')
    if (key.length === 65 && ECDH.convertKey(key, 'prime256v1')) return
  } catch {
    // Not on the curve
  }
  field.report('The subscription is not valid', 'publicKey', field)
})

const base64url = /^[A-Za-z0-9_-]+$/

/** What the browser's PushSubscription.toJSON() gives */
export const pushSubscriptionValidator = vine.create({
  endpoint: vine.string().maxLength(2000).use(pushService()),
  keys: vine.object({
    p256dh: vine.string().maxLength(100).regex(base64url).use(publicKey()),
    // 16 bytes
    auth: vine.string().fixedLength(22).regex(base64url),
  }),
})
pushSubscriptionValidator.messagesProvider = new SimpleMessagesProvider({
  required: 'The subscription is not complete',
  maxLength: 'The subscription is not valid',
  fixedLength: 'The subscription is not valid',
  regex: 'The subscription is not valid',
})
