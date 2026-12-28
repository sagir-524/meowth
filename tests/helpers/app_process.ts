import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, connect, type AddressInfo, type Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import env from '#start/env'
import redis from '@adonisjs/redis/services/main'

/** The real app in processes of its own, and servers for it that can be slow or down */

const ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** After which a process is killed, whatever the test does */
const TIME_LIMIT = 28_000

type Cleanup = (undo: () => Promise<void>) => void

/** Shared by the processes of a test. Under this run's own, so other slots do not hear them */
export const childPrefix = () => `${env.get('REDIS_KEY_PREFIX')}child:`

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function until(what: string, isTrue: () => unknown, limit = 10_000) {
  for (const end = Date.now() + limit; !(await isTrue()); await wait(20)) {
    if (Date.now() > end) throw new Error(`Waited too long for ${what}`)
  }
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))

  return port
}

function run(args: string[], settings: Record<string, string>, cleanup: Cleanup) {
  const child = spawn(
    process.execPath,
    ['--import=@poppinss/ts-exec', '--import=./tests/helpers/stop_settings.ts', ...args],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        // As on a server. Elsewhere it would also write to ".adonisjs/"
        NODE_ENV: 'production',
        SMTP_TLS: 'none',
        LOG_LEVEL: 'info',
        REDIS_KEY_PREFIX: childPrefix(),
        ...settings,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: TIME_LIMIT,
      killSignal: 'SIGKILL',
    }
  )
  const app = { output: '' }
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (text) => (app.output += text))
  }
  // "close" comes after the last output
  const ended = once(child, 'close') as Promise<[number | null, string | null]>
  cleanup(async () => {
    child.kill('SIGKILL')
    await ended
    const keys = await redis.keys(`${childPrefix()}*`)
    // "del" adds this run's own prefix itself
    if (keys.length) {
      await redis.del(...keys.map((key) => key.slice(env.get('REDIS_KEY_PREFIX').length)))
    }
  })

  return Object.assign(app, {
    signal: (name: NodeJS.Signals) => child.kill(name),
    isRunning: () => child.exitCode === null && child.signalCode === null,
    /** Waits for the end. A null code means that it was killed */
    async ended() {
      const [code] = await ended
      return code
    },
  })
}

export type AppProcess = Awaited<ReturnType<typeof startServer>>

/** "node bin/server.js", ready for requests */
export async function startServer(settings: Record<string, string>, cleanup: Cleanup) {
  const port = await freePort()
  const server = run(
    ['bin/server.ts'],
    { HOST: '127.0.0.1', PORT: String(port), ...settings },
    cleanup
  )
  const url = `http://127.0.0.1:${port}`
  await until(
    'the server to start',
    async () => {
      if (!server.isRunning()) throw new Error(`The server ended:\n${server.output}`)
      return fetch(`${url}/health`).then(
        ({ ok }) => ok,
        () => false
      )
    },
    20_000
  )

  return Object.assign(server, { url, port })
}

/** "node ace worker", waiting for jobs */
export async function startWorker(settings: Record<string, string>, cleanup: Cleanup) {
  const worker = run(['ace.js', 'worker'], settings, cleanup)
  await until(
    'the worker to start',
    () => {
      if (!worker.isRunning()) throw new Error(`The worker ended:\n${worker.output}`)
      return worker.output.includes('Starting worker')
    },
    20_000
  )

  return worker
}

/** A way to the Redis of the tests that can be cut, or go silent, without touching Redis */
export async function redisProxy(cleanup: Cleanup) {
  const sockets = new Set<Socket>()
  let silent = false
  const server = createServer((near) => {
    const far = connect(env.get('REDIS_PORT'), env.get('REDIS_HOST'))
    for (const [from, to] of [
      [near, far],
      [far, near],
    ]) {
      sockets.add(from)
      from.on('data', (data) => silent || to.write(data))
      from.on('error', () => {})
      from.on('close', () => {
        sockets.delete(from)
        to.destroy()
      })
    }
  })
  const listen = async (port: number) => {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
  }
  const cut = async () => {
    if (!server.listening) return
    const closed = once(server, 'close')
    server.close()
    for (const socket of sockets) socket.destroy()
    await closed
  }
  await listen(0)
  const { port } = server.address() as AddressInfo
  cleanup(cut)

  return {
    settings: { REDIS_HOST: '127.0.0.1', REDIS_PORT: String(port) },
    cut,
    /** Takes what it gets and never answers */
    silence: () => (silent = true),
    restore: () => listen(port),
  }
}

/**
 * A mail server that takes its time to accept each mail, or forever. "mails" has
 * those it accepted, and "arriving" counts those it was given.
 */
export async function slowMailServer(delay: number, cleanup: Cleanup) {
  const found = { mails: [] as string[], arriving: 0 }
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {}).on('close', () => sockets.delete(socket))
    socket.setEncoding('utf8').write('220 test\r\n')
    let text = ''
    let isMail = false
    socket.on('data', async (data) => {
      text += data
      let end
      while ((end = text.indexOf(isMail ? '\r\n.\r\n' : '\r\n')) >= 0) {
        const part = text.slice(0, end)
        text = text.slice(end + (isMail ? 5 : 2))
        if (isMail) {
          isMail = false
          found.arriving++
          if (delay === Infinity) return
          await wait(delay)
          found.mails.push(part)
          socket.write('250 taken\r\n')
        } else if (/^data/i.test(part)) {
          isMail = true
          socket.write('354 go on\r\n')
        } else if (/^quit/i.test(part)) {
          socket.end('221 bye\r\n')
        } else {
          socket.write('250 ok\r\n')
        }
      }
    })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup(async () => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  const { port } = server.address() as AddressInfo

  return Object.assign(found, { settings: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port) } })
}
