/**
 * Boots the app in a process of its own, with the environment it was started
 * with, and prints what one probe found. For settings that are read once, at
 * start. Run through "run_child_app.ts".
 */

import 'reflect-metadata'
import { Ignitor, prettyPrintError } from '@adonisjs/core/ignitor'
import { configProvider } from '@adonisjs/core'
import { RequestFactory } from '@adonisjs/core/factories/http'
import { createServer, get } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import type { ApplicationService } from '@adonisjs/core/types'

const APP_ROOT = new URL('../../', import.meta.url)

const probes = {
  /** Which Redis database each user of Redis writes to */
  async redisDatabases(app: ApplicationService) {
    const { default: env } = await import('#start/env')
    const { Redis } = await import('ioredis')
    const prefix = env.get('REDIS_KEY_PREFIX')

    const watcher = new Redis({
      host: env.get('REDIS_HOST'),
      port: env.get('REDIS_PORT'),
      password: env.get('REDIS_PASSWORD')?.release(),
    })
    const monitor = await watcher.monitor()
    const seen: { database: string; line: string }[] = []
    monitor.on('monitor', (_time, args: string[], _source, database: string) => {
      const line = args.join(' ')
      // "lua" is what a script did inside, which "eval" already stands for
      if (line.includes(prefix)) seen.push({ database, line })
    })

    const session = await configProvider.resolve<any>(app, app.config.get('session'))
    const store = session.stores.redis(null, session)
    await store.write('child-session', { userId: 1 })

    const limiter = await app.container.make('limiter.manager')
    await limiter.use({ requests: 5, duration: '1 minute' }).consume('child-limit')

    const { default: CheckLimits } = await import('#jobs/check_limits')
    await CheckLimits.dispatch({ id: 1 })

    const transmit = await app.container.make('transmit')
    transmit.broadcast('child-channel', 'hello')

    // Publishing is not awaited by anything
    const published = () => seen.some(({ line }) => /^publish /i.test(line))
    for (let tries = 0; tries < 100 && !published(); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }

    const usedBy = (part: RegExp) => [
      ...new Set(seen.filter(({ line }) => part.test(line)).map(({ database }) => database)),
    ]
    const found = {
      session: usedBy(/child-session/),
      limiter: usedBy(/child-limit/),
      queue: usedBy(/::jobs::|check_?limits/i),
      transmit: usedBy(/^publish .*transmit::broadcast/i),
      all: usedBy(/./),
    }

    // Only the keys of this process's own prefix, in every database it used
    const cleaner = watcher.duplicate()
    for (const database of new Set([...found.all, '0'])) {
      await cleaner.select(Number(database))
      const keys = await cleaner.keys(`${prefix}*`)
      if (keys.length) await cleaner.del(...keys)
    }
    monitor.disconnect()
    cleaner.disconnect()
    watcher.disconnect()

    return found
  },

  /**
   * The address the app sees for a request with "X-Forwarded-For", sent from the
   * given address of this machine, with the app's own http config
   */
  async clientAddresses(app: ApplicationService) {
    const config = app.config.get<any>('app.http')
    const manager = await app.container.make('encryption')
    const encryption = manager.use()
    const server = createServer((req, res) => {
      const request = new RequestFactory().merge({ req, res, config, encryption }).create()
      res.end(request.ip())
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo

    const seenFrom = (localAddress: string, forwarded: string) =>
      new Promise<string>((resolve, reject) => {
        const headers = { 'x-forwarded-for': forwarded }
        get({ host: '127.0.0.1', port, localAddress, headers, agent: false }, (response) => {
          let body = ''
          response.on('data', (chunk) => (body += chunk))
          response.on('end', () => resolve(body))
        }).on('error', reject)
      })

    const found = {
      trusted: await seenFrom('127.0.0.2', '203.0.113.9'),
      untrusted: await seenFrom('127.0.0.3', '203.0.113.9'),
      throughTwo: await seenFrom('127.0.0.2', '198.51.100.7, 203.0.113.9, 10.1.2.3'),
    }
    server.close()

    return found
  },

  /** Which mailer sends, and what carries its mails. Sends nothing */
  async mailer() {
    const { default: mail } = await import('@adonisjs/mail/services/main')
    const mailer = mail.use()

    return { name: mailer.name, transport: mailer.transport.constructor.name }
  },

  /** Where attached files are kept, and whether Drive would serve them by itself */
  async disk(app: ApplicationService) {
    const { Disk } = await import('@adonisjs/drive')
    const { default: router } = await import('@adonisjs/core/services/router')
    const disk = await app.container.make(Disk)
    router.commit()
    const routes = Object.values(router.toJSON()).flat()

    return {
      driver: disk.driver.constructor.name,
      loadsS3: Object.keys(createRequire(import.meta.url).cache).some((path) =>
        path.includes('client-s3')
      ),
      links: routes.some(({ name }) => name?.startsWith('drive.')),
    }
  },

  /** What "node ace user:reset-password" does, without its prompts */
  async resetPassword() {
    const { findUserByEmail, resetPassword } = await import('#services/auth/user_account_service')
    const user = await findUserByEmail(process.env.RESET_EMAIL!)
    await resetPassword(user!, { password: 'another-one', passwordConfirmation: 'another-one' })

    return { id: user!.id }
  },

  /** How many connections the pool opens for more queries than it allows */
  async pool() {
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const queries = Array.from({ length: 12 }, () =>
      db.rawQuery('select pg_backend_pid() as pid, pg_sleep(0.05)')
    )
    const results = await Promise.all(queries)

    return { connections: new Set(results.map(({ rows }) => rows[0].pid)).size }
  },
}

export type Probes = typeof probes

const app = new Ignitor(APP_ROOT, {
  importer: (path) =>
    import(path.startsWith('./') || path.startsWith('../') ? new URL(path, APP_ROOT).href : path),
}).createApp('console')

try {
  await app.init()
  await app.boot()
  await app.start(async () => {})
  const found = await probes[process.argv[2] as keyof Probes](app)
  process.stdout.write(`\nRESULT ${JSON.stringify(found)}\n`)
} catch (error) {
  process.exitCode = 1
  await prettyPrintError(error)
} finally {
  await app.terminate()
}
