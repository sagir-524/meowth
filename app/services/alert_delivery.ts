import type Notification from '#models/notification'

/**
 * Where limit alerts leave the worker for people's devices. Live messages to
 * open screens and web push are added here.
 *
 * Called in the worker process, once per checked expense, right after its
 * alerts (one per limit reached) and their "notification_recipients" rows are
 * committed. It is not called again if it fails or the worker stops halfway:
 * the alerts are saved, and people still find them in the app. So one channel,
 * or one device, must not stop the others: catch errors where they happen.
 */
export async function deliverAlerts(_alerts: Notification[]): Promise<void> {}
