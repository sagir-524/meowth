/**
 * "web-push" ships without types. Only the parts used by the push services and
 * the "push:keys" command are declared here.
 */
declare module 'web-push' {
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string }

  /** Encrypts the message and signs the request, without sending it */
  export function generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string }
      /** Seconds */
      TTL: number
      urgency: 'very-low' | 'low' | 'normal' | 'high'
    }
  ): {
    method: 'POST'
    endpoint: string
    headers: Record<string, string | number>
    body: Buffer<ArrayBuffer>
  }
}
