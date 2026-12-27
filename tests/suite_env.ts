/*
|--------------------------------------------------------------------------
| Per-suite test environment
|--------------------------------------------------------------------------
|
| Imported by "bin/test.ts" before the app boots. It gives each suite its own
| database, ports, Redis key prefix, attachments folder and web push keys so
| that suites can run at the same time.
| Variables set here win over every ".env" file and over the shell, which keeps
| tests away from the development database.
|
*/

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { generateVAPIDKeys } from 'web-push'

const SUITES = {
  unit: { port: 3401, hmrPort: 24701 },
  functional: { port: 3402, hmrPort: 24702 },
  browser: { port: 3403, hmrPort: 24703 },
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

process.env.DB_DATABASE = `meowth_test_${suite}`
process.env.REDIS_KEY_PREFIX = `meowth_test:${suite}:`
process.env.HOST = 'localhost'
process.env.PORT = String(SUITES[suite].port)
process.env.VITE_HMR_PORT = String(SUITES[suite].hmrPort)
// A folder of this run's own, removed when it ends (see "bootstrap.ts")
process.env.ATTACHMENTS_PATH = join(tmpdir(), `meowth-test-attachments-${suite}-${process.pid}`)
// Throwaway keys, so that tests are the same with and without web push set up
const vapid = generateVAPIDKeys()
process.env.VAPID_PUBLIC_KEY = vapid.publicKey
process.env.VAPID_PRIVATE_KEY = vapid.privateKey
process.env.VAPID_SUBJECT = 'mailto:push@example.com'
// Mails are faked. Should one get past that, nothing listens here
process.env.SMTP_HOST = '127.0.0.1'
process.env.SMTP_PORT = '1'
process.env.MAIL_FROM_ADDRESS = 'meowth@example.com'
process.env.MAIL_FROM_NAME = 'Meowth'
// The links in them. A fixed one, to tell it from the Host header of a request
process.env.APP_URL = 'https://meowth.example.com'
