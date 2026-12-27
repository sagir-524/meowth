import transmit from '@adonisjs/transmit/services/main'
import type { Browser } from '#tests/helpers/browser'

/** An open stream, with everything that reaches it */
export async function listen(visit: Browser, uid: string, channel: string) {
  const stream = await visit(`/__transmit/events?uid=${uid}`)
  const { status } = await visit('/__transmit/subscribe', { uid, channel })
  const messages: { channel: string; payload: any }[] = []
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
  const reading = (async () => {
    let buffer = ''
    while (true) {
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (chunk.done) return
      buffer += chunk.value
      let found
      while ((found = buffer.match(/data: (.*)\n\n/))) {
        buffer = buffer.slice(found.index! + found[0].length)
        const message = JSON.parse(found[1])
        // Sent every 25 seconds to keep the stream open
        if (message.channel !== '$$transmit/ping') messages.push(message)
      }
    }
  })()

  return {
    status,
    messages,
    /** Waits until everything sent so far has arrived, and ends the stream */
    async close() {
      transmit.broadcast(channel, 'last')
      for (let wait = 0; messages.at(-1)?.payload !== 'last'; wait++) {
        if (wait === 400) throw new Error('The stream got nothing')
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      messages.pop()
      // What Redis brings back a second time would come after that
      await new Promise((resolve) => setTimeout(resolve, 100))
      await reader.cancel().catch(() => {})
      await reading
    },
  }
}
