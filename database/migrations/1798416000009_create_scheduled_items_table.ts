import { BaseSchema } from '@adonisjs/lucid/schema'

/** Rent, bills and subscriptions: costs that are known before they are paid */
export default class extends BaseSchema {
  protected tableName = 'scheduled_items'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.string('name', 100).notNullable()
      // Paisa. What is paid in the end may differ.
      table.bigInteger('amount').notNullable()
      table.integer('category_id').notNullable()
      // Always "expense", so that the foreign key refuses income categories
      table.string('kind', 20).notNullable().defaultTo('expense')
      // The account it is usually paid from
      table
        .integer('account_id')
        .nullable()
        .references('id')
        .inTable('accounts')
        .onDelete('SET NULL')
        .index()

      table.string('frequency', 20).notNullable()
      // Due dates are counted from this one, so that the 31st stays the 31st
      table.date('anchor_on').notNullable()
      // The first due date that is not paid. Null once a one-off is paid.
      table.date('next_due_on').nullable().index()

      table.text('note').nullable()
      table
        .integer('created_by')
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table
        .foreign(['category_id', 'kind'])
        .references(['id', 'kind'])
        .inTable('categories')
        .onDelete('RESTRICT')
      table.index('category_id')

      table.check("kind = 'expense'", [], 'scheduled_items_kind_check')
      table.check('amount > 0', [], 'scheduled_items_amount_check')
      table.check(
        "frequency in ('once', 'weekly', 'monthly', 'yearly')",
        [],
        'scheduled_items_frequency_check'
      )
      table.check(
        "next_due_on is not null or frequency = 'once'",
        [],
        'scheduled_items_next_due_check'
      )
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
