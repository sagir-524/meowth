import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'categories'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.string('name', 100).notNullable()
      table.string('kind', 20).notNullable()
      table.integer('parent_id').nullable()
      // Set on built-in categories, which the app looks up by this key
      table.string('system_key', 50).nullable().unique()

      table.timestamp('archived_at').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table.check("kind in ('income', 'expense')", [], 'categories_kind_check')
      table.check('parent_id <> id', [], 'categories_parent_check')

      // Target of the composite foreign keys here and on transactions
      table.unique(['id', 'kind'])
      table
        .foreign(['parent_id', 'kind'])
        .references(['id', 'kind'])
        .inTable(this.tableName)
        .onDelete('RESTRICT')
    })

    this.schema.raw(
      'create unique index categories_active_name_unique on categories (kind, parent_id, lower(name)) nulls not distinct where archived_at is null'
    )

    this.defer(async (db) => {
      const now = new Date()
      const builtIn = [
        { system_key: 'bank_charges', name: 'Bank charges', kind: 'expense' },
        { system_key: 'unrecorded_cash_expense', name: 'Unrecorded cash', kind: 'expense' },
        { system_key: 'unrecorded_cash_income', name: 'Unrecorded cash', kind: 'income' },
      ]

      await db
        .table(this.tableName)
        .multiInsert(builtIn.map((row) => ({ ...row, created_at: now, updated_at: now })))
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
