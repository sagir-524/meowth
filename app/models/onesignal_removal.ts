import { OnesignalRemovalSchema } from '#database/schema'

/** An address that OneSignal has to forget. Written by app/services/onesignal_removals.ts. */
export default class OneSignalRemoval extends OnesignalRemovalSchema {
  static table = 'onesignal_removals'
}
