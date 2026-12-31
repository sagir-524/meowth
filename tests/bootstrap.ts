import env from '#start/env'
import mail from '@adonisjs/mail/services/main'
import queue from '@adonisjs/queue/services/main'
import { rm } from 'node:fs/promises'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { assert } from '@japa/assert'
import app from '@adonisjs/core/services/app'
import type { Config } from '@japa/runner/types'
import { pluginAdonisJS } from '@japa/plugin-adonisjs'
import { dbAssertions } from '@adonisjs/lucid/plugins/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { browserClient } from '@japa/browser-client'
import { authBrowserClient } from '@adonisjs/auth/plugins/browser_client'
import { sessionBrowserClient } from '@adonisjs/session/plugins/browser_client'

/**
 * This file is imported by the "bin/test.ts" entrypoint file
 */

/**
 * Configure Japa plugins in the plugins array.
 * Learn more - https://japa.dev/docs/runner-config#plugins-optional
 */
export const plugins: Config['plugins'] = [
  assert(),
  pluginAdonisJS(app),
  dbAssertions(app),
  browserClient({ runInSuites: ['browser'] }),
  sessionBrowserClient(app),
  authBrowserClient(app),
]

/**
 * Configure lifecycle function to run before and after all the
 * tests.
 *
 * The setup functions are executed before all the tests
 * The teardown functions are executed after all the tests
 */
export const runnerHooks: Required<Pick<Config, 'setup' | 'teardown'>> = {
  setup: [
    () => {
      /**
       * Migrations are rolled back after the run, so refuse to touch anything
       * that is not a test database.
       */
      const database = env.get('DB_DATABASE')
      if (!database.startsWith('meowth_test_')) {
        throw new Error(`Refusing to run tests against the "${database}" database`)
      }
    },
    () => testUtils.db().migrate(),
    () => {
      // Jobs stay in memory, or tests would leave them in Redis. No worker runs.
      queue.fake()
    },
    () => {
      // Mails stay in memory too (see "helpers/mail.ts"). Never restore the real one
      mail.fake()
    },
  ],
  teardown: [
    async () => {
      // Only the folder "suite_env.ts" made up for this run
      const folder = attachmentsPath()
      if (folder.includes('meowth-test-attachments-')) {
        await rm(folder, { recursive: true, force: true })
      }
    },
  ],
}

/**
 * Configure suites by tapping into the test suite instance.
 * Learn more - https://japa.dev/docs/test-suites#lifecycle-hooks
 */
export const configureSuite: Config['configureSuite'] = (suite) => {
  if (['browser', 'functional', 'e2e'].includes(suite.name)) {
    return suite.setup(() => testUtils.httpServer().start())
  }
}
