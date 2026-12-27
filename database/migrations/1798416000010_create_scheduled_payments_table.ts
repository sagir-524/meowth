import { BaseSchema } from '@adonisjs/lucid/schema'

/** The due dates of scheduled items that were marked as paid */
export default class extends BaseSchema {
  protected tableName = 'scheduled_payments'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table
        .integer('scheduled_item_id')
        .notNullable()
        .references('id')
        .inTable('scheduled_items')
        .onDelete('CASCADE')
      table.date('due_on').notNullable()
      // The expense. Null once that is deleted, which makes the date unpaid
      // again. Only the ledger does so, and it moves the item's next due date.
      table
        .integer('transaction_id')
        .nullable()
        .unique()
        .references('id')
        .inTable('transactions')
        .onDelete('RESTRICT')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      // A due date is never paid twice
      table.unique(['scheduled_item_id', 'due_on'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
