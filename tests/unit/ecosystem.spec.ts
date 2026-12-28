import { createRequire } from 'node:module'
import { test } from '@japa/runner'
import { STOP } from '#services/stopping'
import adonisrc from '../../adonisrc.js'

/** What "ecosystem.config.cjs" tells PM2 */

const require = createRequire(import.meta.url)
const FILE = '../../ecosystem.config.cjs'

/** The file as PM2 reads it, with these variables in its shell */
function load(variables: Record<string, string> = {}) {
  const names = ['APP_DIR', 'ENV_PATH', 'WEB_PROCESSES']
  const before = names.map((name) => [name, process.env[name]] as const)
  const given: Record<string, string> = {
    APP_DIR: '/srv/app/current/build',
    ENV_PATH: '/srv/app/env',
    ...variables,
  }
  const set = (name: string, value?: string) => {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }

  for (const name of names) set(name, given[name])
  delete require.cache[require.resolve(FILE)]
  try {
    const [web, worker] = require(FILE).apps
    return { web, worker }
  } finally {
    for (const [name, value] of before) set(name, value)
  }
}

test.group('The PM2 file', () => {
  test('gives a process longer to stop than the app takes', ({ assert }) => {
    for (const app of Object.values(load())) {
      assert.isAbove(app.kill_timeout, STOP.work + STOP.closing)
    }
  })

  test('runs one worker, and the web server in cluster mode', ({ assert }) => {
    const { web, worker } = load({ WEB_PROCESSES: '3' })

    assert.deepInclude(worker, { exec_mode: 'fork', instances: 1, args: 'worker' })
    assert.deepInclude(web, { exec_mode: 'cluster', instances: 3 })
    assert.equal(load().web.instances, 2)
    // PM2's own 3 seconds stop the old process before a slow new one listens
    assert.isAtLeast(web.listen_timeout, 30_000)
  })

  test('starts both through the link, with the same secrets folder', ({ assert }) => {
    for (const app of Object.values(load())) {
      assert.equal(app.cwd, '/srv/app/current/build')
      assert.deepEqual(app.env, { NODE_ENV: 'production', ENV_PATH: '/srv/app/env' })
    }
  })

  test('refuses a missing or relative folder, and a wrong number', ({ assert }) => {
    for (const name of ['APP_DIR', 'ENV_PATH']) {
      assert.throws(() => load({ [name]: '' }), `Set ${name}`)
      assert.throws(() => load({ [name]: 'current/build' }), `Set ${name}`)
    }
    for (const value of ['0', '-1', '1.5', 'max']) {
      assert.throws(() => load({ WEB_PROCESSES: value }), 'WEB_PROCESSES')
    }
  })

  test('is copied into the build', ({ assert }) => {
    assert.include(
      adonisrc.metaFiles!.map((file) => (typeof file === 'string' ? file : file.pattern)),
      'ecosystem.config.cjs'
    )
  })
})
