import { readdir } from 'node:fs/promises'
import { test } from '@japa/runner'
import type { LucidModel } from '@adonisjs/lucid/types/model'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'

/**
 * Columns with a foreign key that have no relation of their own, and why. Those that only
 * repeat the household or the owner beside an id are for PostgreSQL to check.
 */
const WITHOUT_RELATION: Record<string, string> = {
  'scheduled_items.account_owner_id': 'The owner of "account"',
  'transactions.from_owner_id': 'The owner of "fromAccount"',
  'transactions.to_owner_id': 'The owner of "toAccount"',
}

async function models(): Promise<LucidModel[]> {
  const names = await readdir(app.makePath('app/models'))
  const files = names.filter((name) => name.endsWith('.ts'))
  const found = await Promise.all(
    files.map(async (name) => {
      const { default: model } = await import(`#models/${name.replace(/\.ts$/, '')}`)
      return model as LucidModel
    })
  )
  for (const model of found) model.boot()
  return found
}

test.group('Relations of the models', () => {
  test('PostgreSQL has the columns of each', async () => {
    for (const model of await models()) {
      for (const name of model.$relationsDefinitions.keys()) {
        // Joins the two tables, so a wrong key is an error
        await model.query().whereHas(name as never, () => {})
      }
    }
  })

  test('every column that refers to a model has one', async ({ assert }) => {
    const all = await models()
    const { rows }: { rows: { table: string; column: string }[] } = await db.rawQuery(
      `select distinct keys.conrelid::regclass::text as "table", attname::text as "column"
        from pg_constraint as keys
        join pg_attribute on attrelid = keys.conrelid and attnum = any(keys.conkey)
        where contype = 'f' and attname like any (array['%\\_id', '%\\_by'])`
    )

    const missing = rows.filter(({ table, column }) => {
      const model = all.find((each) => each.table === table)
      if (!model || WITHOUT_RELATION[`${table}.${column}`]) return false
      return ![...model.$relationsDefinitions.values()].some((relation) => {
        if (relation.type !== 'belongsTo') return false
        relation.boot()
        return model.$getColumn(relation.foreignKey)?.columnName === column
      })
    })
    assert.deepEqual(missing, [])
  })
})
