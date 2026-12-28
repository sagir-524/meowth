import { test } from '@japa/runner'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { found, start } from '#tests/helpers/run_child_app'

/**
 * Settings are read once, when the app starts, so each test starts the app in a
 * process of its own. That takes seconds, so these have a longer time limit.
 */
const TIME_LIMIT = 30_000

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

const APP_ID = '3b0c5f6e-1d2a-4c8b-9e7f-0a1b2c3d4e5f'
const ONESIGNAL = {
  MAIL_DRIVER: 'onesignal',
  ONESIGNAL_APP_ID: APP_ID,
  ONESIGNAL_API_KEY: 'not-a-real-key',
}
const NO_SMTP = { SMTP_HOST: '', SMTP_PORT: '' }

test.group('Settings at start | mail', (group) => {
  /**
   * An empty folder for the ".env" files, or one of this machine could fill in a
   * value that a test leaves out. The rest comes from this process.
   */
  let noEnvFiles = ''
  group.setup(async () => {
    noEnvFiles = await mkdtemp(join(tmpdir(), 'meowth-test-env-'))

    return () => rm(noEnvFiles, { recursive: true, force: true })
  })

  const settings = (env: Record<string, string>) => ({ ENV_PATH: noEnvFiles, ...env })

  test('mail goes by SMTP unless MAIL_DRIVER says otherwise', async ({ assert }) => {
    const mailer = await found('mailer', settings({ MAIL_DRIVER: '', ONESIGNAL_API_KEY: '' }))

    assert.deepEqual(mailer, { name: 'smtp', transport: 'SMTPTransport' })
  }).timeout(TIME_LIMIT)

  test('OneSignal needs no SMTP variables, not even in production', async ({ assert }) => {
    const env = settings({ ...ONESIGNAL, ...NO_SMTP, NODE_ENV: 'production' })

    assert.deepEqual(await found('mailer', env), {
      name: 'onesignal',
      transport: 'OneSignalTransport',
    })
  }).timeout(TIME_LIMIT)

  test('OneSignal needs its app id and key, also outside production', async ({ assert }) => {
    const env = settings({ ...ONESIGNAL, ONESIGNAL_APP_ID: '', ONESIGNAL_API_KEY: '' })
    const { failed, output } = await start('mailer', env)

    assert.isTrue(failed)
    assert.notInclude(output, 'RESULT')
    assert.include(output, 'ONESIGNAL_APP_ID must be')
    assert.include(output, 'ONESIGNAL_API_KEY is missing')
  }).timeout(TIME_LIMIT)

  test('refuses an app id that is no UUID, and an unknown driver', async ({ assert }) => {
    const wrongId = await start('mailer', settings({ ...ONESIGNAL, ONESIGNAL_APP_ID: 'meowth' }))
    const wrongDriver = await start('mailer', settings({ MAIL_DRIVER: 'sendgrid' }))

    assert.isTrue(wrongId.failed)
    assert.include(wrongId.output, 'ONESIGNAL_APP_ID')
    assert.isTrue(wrongDriver.failed)
    assert.include(wrongDriver.output, 'MAIL_DRIVER')
  }).timeout(TIME_LIMIT)

  test('production still needs the sender with OneSignal', async ({ assert }) => {
    const env = settings({ ...ONESIGNAL, NODE_ENV: 'production', MAIL_FROM_ADDRESS: '' })
    const { failed, output } = await start('mailer', env)

    assert.isTrue(failed)
    assert.include(output, 'MAIL_FROM_ADDRESS')
  }).timeout(TIME_LIMIT)

  test('SMTP in production still needs its server and the sender', async ({ assert }) => {
    const env = settings({ ...NO_SMTP, NODE_ENV: 'production', MAIL_FROM_ADDRESS: '' })
    const { failed, output } = await start('mailer', env)

    assert.isTrue(failed)
    for (const name of ['SMTP_HOST', 'SMTP_PORT', 'MAIL_FROM_ADDRESS']) {
      assert.include(output, name)
    }
    assert.notInclude(output, 'ONESIGNAL')
  }).timeout(TIME_LIMIT)
})

const S3_NAMES = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY']
const NO_S3 = Object.fromEntries(S3_NAMES.map((name) => [name, '']))

test.group('Settings at start | attached files', (group) => {
  let noEnvFiles = ''
  group.setup(async () => {
    noEnvFiles = await mkdtemp(join(tmpdir(), 'meowth-test-env-'))

    return () => rm(noEnvFiles, { recursive: true, force: true })
  })

  const settings = (env: Record<string, string>) => ({ ENV_PATH: noEnvFiles, ...env })

  test('they are in a folder by default, without the S3 client', async ({ assert }) => {
    const disk = await found('disk', settings({ ...NO_S3, DRIVE_DISK: '' }))

    assert.deepEqual(disk, { driver: 'PrivateFolderDriver', loadsS3: false, links: false })
  }).timeout(TIME_LIMIT)

  test('they are in a bucket with DRIVE_DISK=s3', async ({ assert }) => {
    const disk = await found('disk', settings({ DRIVE_DISK: 's3', NODE_ENV: 'production' }))

    assert.deepEqual(disk, { driver: 'BucketDriver', loadsS3: true, links: false })
  }).timeout(TIME_LIMIT)

  test('a bucket needs all its settings, and an unknown disk is refused', async ({ assert }) => {
    const nothing = await start('disk', settings({ ...NO_S3, DRIVE_DISK: 's3' }))
    const wrong = await start('disk', settings({ DRIVE_DISK: 'minio' }))

    assert.isTrue(nothing.failed)
    for (const name of S3_NAMES) assert.include(nothing.output, name)
    assert.isTrue(wrong.failed)
    assert.include(wrong.output, 'DRIVE_DISK')
  }).timeout(TIME_LIMIT)

  test('an address with a password in it is refused without showing it', async ({ assert }) => {
    const env = settings({ DRIVE_DISK: 's3', S3_ENDPOINT: 'http://me:hush-hush@127.0.0.1:8333' })
    const { failed, output } = await start('disk', env)

    assert.isTrue(failed)
    assert.include(output, 'S3_ENDPOINT')
    assert.notInclude(output, 'hush-hush')
    assert.notInclude(output, 'meowth-secret')
  }).timeout(TIME_LIMIT)
})
