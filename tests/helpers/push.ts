import PushSubscription from '#models/push_subscription'
import type User from '#models/user'
import {
  createDecipheriv,
  createECDH,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DateTime } from 'luxon'

type Answer = number | 'hang' | ((response: ServerResponse) => void)

/** A browser's side of a subscription: its address and keys, and reading what arrives */
export type FakeDevice = ReturnType<Awaited<ReturnType<typeof fakePushService>>['device']>

/**
 * A push service on this machine, so that tests never reach a real one. Every
 * device answers 201 until "answers" says otherwise.
 */
export async function fakePushService(cleanup: (callback: () => void) => void) {
  const received: { path: string; headers: IncomingHttpHeaders; body: Buffer }[] = []
  const answers = new Map<string, Answer>()

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const path = request.url!
    received.push({ path, headers: request.headers, body: Buffer.concat(chunks) })

    const answer = answers.get(path) ?? 201
    if (typeof answer === 'function') answer(response)
    else if (answer !== 'hang') response.writeHead(answer).end()
  })
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  cleanup(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo

  function device() {
    const path = `/send/${randomUUID()}`
    const pair = createECDH('prime256v1')
    pair.generateKeys()
    const auth = randomBytes(16)
    const subscription = {
      endpoint: `http://localhost:${port}${path}`,
      keys: { p256dh: pair.getPublicKey('base64url'), auth: auth.toString('base64url') },
    }

    return {
      subscription,
      answer: (answer: Answer) => answers.set(path, answer),
      requests: () => received.filter((one) => one.path === path),
      /** What the service worker would get, oldest first */
      messages: () =>
        received
          .filter((one) => one.path === path)
          .map(({ body }) => JSON.parse(decrypt(body, pair, auth))),
      /** Saves it as this person's, without a request. Not a new one by default. */
      saveFor: (user: User, createdAt = DateTime.now().minus({ hours: 1 })) =>
        PushSubscription.create({
          userId: user.id,
          createdAt,
          endpoint: subscription.endpoint,
          p256Dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
        }),
    }
  }

  return { device, received }
}

/** RFC 8291, for a message of one record */
function decrypt(body: Buffer, pair: ReturnType<typeof createECDH>, auth: Buffer) {
  const salt = body.subarray(0, 16)
  const senderKey = body.subarray(21, 21 + body[20])
  const encrypted = body.subarray(21 + body[20])

  const info = Buffer.concat([Buffer.from('WebPush: info\0'), pair.getPublicKey(), senderKey])
  const extracted = createHmac('sha256', auth).update(pair.computeSecret(senderKey)).digest()
  const secret = createHmac('sha256', extracted)
    .update(info)
    .update(Buffer.from([1]))
    .digest()
  const derive = (name: string, length: number) =>
    Buffer.from(hkdfSync('sha256', secret, salt, `Content-Encoding: ${name}\0`, length))

  const decipher = createDecipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12))
  decipher.setAuthTag(encrypted.subarray(-16))
  const padded = Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()])

  return padded.subarray(0, padded.lastIndexOf(2)).toString()
}
