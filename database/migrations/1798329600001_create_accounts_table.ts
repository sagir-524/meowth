import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'accounts'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.string('name', 100).notNullable()
      table.string('type', 20).notNullable()
      // The person whose cash this is
      table.integer('user_id').nullable().references('id').inTable('users').onDelete('RESTRICT')

      // Paisa. A card's existing debt is negative.
      table.bigInteger('opening_balance').notNullable().defaultTo(0)

      // Cards only
      table.bigInteger('credit_limit').nullable()
      table.smallint('statement_day').nullable()
      table.smallint('due_day').nullable()

      table.timestamp('archived_at').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table.check("type in ('bank', 'wallet', 'cash', 'card')", [], 'accounts_type_check')
      table.check("user_id is null or type = 'cash'", [], 'accounts_owner_check')
      table.check(
        "num_nonnulls(credit_limit, statement_day, due_day) = case when type = 'card' then 3 else 0 end",
        [],
        'accounts_card_fields_check'
      )
      table.check('credit_limit >= 0', [], 'accounts_credit_limit_check')
      table.check('statement_day between 1 and 31', [], 'accounts_statement_day_check')
      table.check('due_day between 1 and 31', [], 'accounts_due_day_check')
    })

    this.schema.raw(
      'create unique index accounts_active_name_unique on accounts (lower(name)) where archived_at is null'
    )
    this.schema.raw(
      "create unique index accounts_active_cash_owner_unique on accounts (user_id) where type = 'cash' and archived_at is null"
    )
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
