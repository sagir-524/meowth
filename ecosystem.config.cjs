/**
 * The web server and the worker under PM2, from the build of a release. See
 * docs/guide/operations.md.
 *
 * Secrets are not here, but in the ".env" file of the folder ENV_PATH names.
 * A process reads it each time it starts.
 */

const { isAbsolute } = require('node:path')

/**
 * Both are needed. "__dirname" will not do for APP_DIR: it is the folder behind
 * the link to the release, and PM2 would go on starting that release for ever.
 */
function folder(name) {
  const path = process.env[name]
  if (!path || !isAbsolute(path)) throw new Error(`Set ${name} to an absolute path`)
  return path
}

function webProcesses() {
  const value = process.env.WEB_PROCESSES || '2'
  if (!/^[1-9]\d*$/.test(value)) throw new Error('WEB_PROCESSES must be a whole number from 1')
  return Number(value)
}

const shared = {
  cwd: folder('APP_DIR'),
  env: { NODE_ENV: 'production', ENV_PATH: folder('ENV_PATH') },
  // Longer than a stop may take (app/services/stopping.ts)
  kill_timeout: 25_000,
  // Keeps trying, for longer each time, while PostgreSQL or Redis are not up yet
  exp_backoff_restart_delay: 200,
  merge_logs: true,
}

module.exports = {
  apps: [
    {
      ...shared,
      name: 'meowth-web',
      script: 'bin/server.js',
      exec_mode: 'cluster',
      instances: webProcesses(),
      // On a reload, the old process is stopped once the new one listens, or after
      // this long if it never does. PM2's 3 seconds are too short on a busy server
      listen_timeout: 30_000,
      max_memory_restart: '700M',
    },
    {
      ...shared,
      name: 'meowth-worker',
      script: 'ace.js',
      args: 'worker',
      exec_mode: 'fork',
      // Never more: each would repeat the sweeps of the others
      instances: 1,
      max_memory_restart: '500M',
    },
  ],
}
