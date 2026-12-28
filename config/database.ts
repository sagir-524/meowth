import env from '#start/env'
import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/lucid'
import { pgTypes } from '#services/pg_types'

/**
 * Connections each process may open. PostgreSQL has about 100 for everything on
 * the server. Code inside a transaction must use its client: a query without it
 * takes a second connection, and enough of those wait for one another.
 */
const poolMax = env.get('DB_POOL_MAX') ?? 5

const dbConfig = defineConfig({
  /**
   * Default connection used for all queries.
   */
  connection: 'pg',

  connections: {
    /**
     * PostgreSQL connection.
     */
    pg: {
      client: 'pg',

      // Knex keeps 2 open, which a maximum of 1 does not allow
      pool: { min: Math.min(2, poolMax), max: poolMax },

      connection: {
        host: env.get('DB_HOST'),
        port: env.get('DB_PORT'),
        user: env.get('DB_USER'),
        password: env.get('DB_PASSWORD').release(),
        database: env.get('DB_DATABASE'),
        types: pgTypes,
      },

      migrations: {
        /**
         * Sort migration files naturally by filename.
         */
        naturalSort: true,

        /**
         * Paths containing migration files.
         */
        paths: ['database/migrations'],
      },

      schemaGeneration: {
        enabled: true,
        rulesPaths: ['./database/schema_rules.js'],
      },

      debug: app.inDev,
    },
  },
})

export default dbConfig
