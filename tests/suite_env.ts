/*
|--------------------------------------------------------------------------
| Per-suite test environment
|--------------------------------------------------------------------------
|
| Imported by "bin/test.ts" before the app boots. It gives each suite its own
| database, ports, Redis key prefix, attachments folder, bucket and web push keys so
| that suites can run at the same time.
| TEST_SLOT (1 to 99, from the shell) gives a run a set of its own, so that the
| same suite can run more than once, in one checkout or in several.
| Variables set here win over every ".env" file and over the shell, which keeps
| tests away from the development database.
|
*/

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { generateVAPIDKeys } from 'web-push'
import type Env from '#start/env'

const SUITES = {
  unit: { index: 1, port: 3401, hmrPort: 24701 },
  functional: { index: 2, port: 3402, hmrPort: 24702 },
  browser: { index: 3, port: 3403, hmrPort: 24703 },
}

const stringFlag = { type: 'string' } as const

const { positionals } = parseArgs({
  args: process.argv.slice(2),
  strict: false,
  allowPositionals: true,
  options: {
    files: stringFlag,
    groups: stringFlag,
    tags: stringFlag,
    tests: stringFlag,
    reporters: stringFlag,
    timeout: stringFlag,
    retries: stringFlag,
  },
})

/**
 * A run without exactly one suite name (for example "node ace test") shares the
 * functional suite's resources.
 */
const [first, ...others] = positionals
const suite =
  others.length === 0 && first && Object.hasOwn(SUITES, first)
    ? (first as keyof typeof SUITES)
    : 'functional'

const slot = process.env.TEST_SLOT || ''
if (slot && !/^[1-9]\d?$/.test(slot)) {
  throw new Error(`TEST_SLOT must be a whole number from 1 to 99, not "${slot}"`)
}
const name = slot ? `${suite}_${slot}` : suite

/**
 * With a slot: ports 10011 to 10993, and 20011 to 20993 for HMR. They end in the
 * suite's number (1 to 3), so no two slots or suites meet. All are below the
 * ports Linux gives out by itself.
 */
const { port, hmrPort } = slot
  ? {
      port: 10000 + Number(slot) * 10 + SUITES[suite].index,
      hmrPort: 20000 + Number(slot) * 10 + SUITES[suite].index,
    }
  : SUITES[suite]

process.env.DB_DATABASE = `meowth_test_${name}`
process.env.REDIS_KEY_PREFIX = `meowth_test:${name}:`
// The defaults, whatever ".env" says. An empty value would not win over it
process.env.REDIS_DB = '0'
process.env.DB_POOL_MAX = '5'
process.env.TRUST_PROXY = 'loopback'
process.env.HOST = 'localhost'
process.env.PORT = String(port)
process.env.VITE_HMR_PORT = String(hmrPort)
// A folder of this run's own, removed when it ends (see "bootstrap.ts")
process.env.ATTACHMENTS_PATH = join(tmpdir(), `meowth-test-attachments-${name}-${process.pid}`)
process.env.ATTACHMENTS_TOTAL_LIMIT = '20gb'
// In that folder, whatever ".env" says. Tests of the S3 store ask for it themselves
// ("helpers/s3_store.ts"), and reach only the local SeaweedFS and a bucket of this
// suite and slot, which they make and remove. The one of development is "meowth"
process.env.DRIVE_DISK = 'fs'
process.env.S3_ENDPOINT = 'http://127.0.0.1:8333'
process.env.S3_REGION = 'us-east-1'
process.env.S3_BUCKET = `meowth-test-${name.replace('_', '-')}`
process.env.S3_ACCESS_KEY = 'meowth'
process.env.S3_SECRET_KEY = 'meowth-secret'
// Throwaway keys, so that tests are the same with and without web push set up
const vapid = generateVAPIDKeys()
process.env.VAPID_PUBLIC_KEY = vapid.publicKey
process.env.VAPID_PRIVATE_KEY = vapid.privateKey
process.env.VAPID_SUBJECT = 'mailto:push@example.com'
// Mails are faked. Should one get past that, nothing listens here. "smtp", so
// that no ".env" can have a test send real mail through OneSignal
process.env.MAIL_DRIVER = 'smtp'
process.env.SMTP_HOST = '127.0.0.1'
process.env.SMTP_PORT = '1'
process.env.MAIL_FROM_ADDRESS = 'meowth@example.com'
process.env.MAIL_FROM_NAME = 'Meowth'
// The links in them. A fixed one, to tell it from the Host header of a request
process.env.APP_URL = 'https://meowth.example.com'

/**
 * Creates the database of a slot when it is not there yet. The others come from
 * "docker/postgres/init.sql". Called once the environment files are read, which
 * say where PostgreSQL is.
 */
export async function createSlotDatabase(env: typeof Env) {
  if (!slot) return

  const { default: pg } = await import('pg')
  const client = new pg.Client({
    host: env.get('DB_HOST'),
    port: env.get('DB_PORT'),
    user: env.get('DB_USER'),
    password: env.get('DB_PASSWORD').release(),
    database: 'postgres',
  })
  await client.connect()
  try {
    // Runs that start at once take turns. The lock ends with the connection
    await client.query("SELECT pg_advisory_lock(hashtext('meowth_test_slot'))")
    const database = env.get('DB_DATABASE')
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      database,
    ])
    if (!rowCount) await client.query(`CREATE DATABASE ${client.escapeIdentifier(database)}`)
  } finally {
    await client.end()
  }
}
