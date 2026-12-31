import { OnesignalRemovalSchema } from '#database/schema'

/** An address that OneSignal has to forget. Written by app/services/mail/onesignal_removal_service.ts. */
export default class OneSignalRemoval extends OnesignalRemovalSchema {
  static table = 'onesignal_removals'
}
