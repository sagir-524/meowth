import { test } from '@japa/runner'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Probes } from '../helpers/child_app.js'

/**
 * Settings are read once, when the app starts, so each test starts the app in a
 * process of its own. That takes seconds, so these have a longer time limit.
 */
const TIME_LIMIT = 30_000

const SCRIPT = fileURLToPath(new URL('../helpers/child_app.ts', import.meta.url))

function start(probe: keyof Probes, env: Record<string, string>) {
  return new Promise<{ failed: boolean; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--import=@poppinss/ts-exec', SCRIPT, probe],
      { env: { ...process.env, ...env }, timeout: TIME_LIMIT - 5000 },
      (error, stdout, stderr) => resolve({ failed: error !== null, output: stdout + stderr })
    )
  })
}

async function found<K extends keyof Probes>(probe: K, env: Record<string, string>) {
  const { failed, output } = await start(probe, env)
  const result = output.match(/^RESULT (.*)$/m)
  if (failed || !result) throw new Error(`The app did not answer:\n${output}`)

  return JSON.parse(result[1]) as Awaited<ReturnType<Probes[K]>>
}

test.group('Settings at start', () => {
  test('the app refuses to start with values that are not allowed', async ({ assert }) => {
    const { failed, output } = await start('pool', {
      TRUST_PROXY: 'true',
      DB_POOL_MAX: '0',
      REDIS_DB: '-1',
    })

    assert.isTrue(failed)
    assert.notInclude(output, 'RESULT')
    for (const name of ['TRUST_PROXY', 'DB_POOL_MAX', 'REDIS_DB']) assert.include(output, name)
  }).timeout(TIME_LIMIT)

  test('sessions, limits, jobs and live messages use REDIS_DB', async ({ assert }) => {
    const databases = await found('redisDatabases', {
      REDIS_DB: '9',
      REDIS_KEY_PREFIX: `meowth_test:child:${process.pid}:`,
      SESSION_DRIVER: 'redis',
      LIMITER_STORE: 'redis',
    })

    assert.deepEqual(databases, {
      session: ['9'],
      limiter: ['9'],
      queue: ['9'],
      transmit: ['9'],
      all: ['9'],
    })
  }).timeout(TIME_LIMIT)

  test('each proxy of a TRUST_PROXY list is believed, and no other address', async ({ assert }) => {
    const addresses = await found('clientAddresses', { TRUST_PROXY: '127.0.0.2,10.0.0.0/8' })

    assert.deepEqual(addresses, {
      trusted: '203.0.113.9',
      // Its own address, whatever it wrote
      untrusted: '127.0.0.3',
      // Back to the first address that no trusted proxy vouches for
      throughTwo: '203.0.113.9',
    })
  }).timeout(TIME_LIMIT)

  test('a process opens no more connections than DB_POOL_MAX, here {$self}')
    .with([1, 3])
    .run(async ({ assert }, max) => {
      const { connections } = await found('pool', { DB_POOL_MAX: String(max) })

      assert.equal(connections, max)
    })
    .timeout(TIME_LIMIT)
})
