import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'transactions'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.string('type', 20).notNullable()
      // Paisa
      table.bigInteger('amount').notNullable()
      table.date('date').notNullable()

      // Money leaves "from" and arrives in "to"
      table
        .integer('from_account_id')
        .nullable()
        .references('id')
        .inTable('accounts')
        .onDelete('RESTRICT')
      table
        .integer('to_account_id')
        .nullable()
        .references('id')
        .inTable('accounts')
        .onDelete('RESTRICT')
      table.integer('category_id').nullable()

      table.text('note').nullable()
      table
        .integer('created_by')
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      // An income entry needs an income category, and an expense an expense one
      table
        .foreign(['category_id', 'type'])
        .references(['id', 'kind'])
        .inTable('categories')
        .onDelete('RESTRICT')

      table.check('amount > 0', [], 'transactions_amount_check')
      table.check(
        `case type
          when 'expense' then
            from_account_id is not null and to_account_id is null and category_id is not null
          when 'income' then
            from_account_id is null and to_account_id is not null and category_id is not null
          when 'transfer' then
            from_account_id is not null and to_account_id is not null
            and from_account_id <> to_account_id and category_id is null
          when 'loan' then
            num_nonnulls(from_account_id, to_account_id) = 1 and category_id is null
          else false
        end`,
        [],
        'transactions_shape_check'
      )

      // Newest first, for the whole household, one account or one category.
      // The same indexes serve account balances and month totals.
      table.index(['date', 'id'])
      table.index(['from_account_id', 'date', 'id'])
      table.index(['to_account_id', 'date', 'id'])
      table.index(['category_id', 'date', 'id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
