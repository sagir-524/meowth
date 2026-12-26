import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'notifications'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()

      // An alert outlives all three, so what its text needs is copied below
      table
        .integer('limit_check_id')
        .nullable()
        .references('id')
        .inTable('limit_checks')
        .onDelete('SET NULL')
      table
        .integer('transaction_id')
        .nullable()
        .references('id')
        .inTable('transactions')
        .onDelete('SET NULL')
      // The category that has the limit: the expense's own or its parent
      table
        .integer('category_id')
        .nullable()
        .references('id')
        .inTable('categories')
        .onDelete('SET NULL')

      table.string('category_name', 100).notNullable()
      // The category of the expense
      table.string('expense_category_name', 100).notNullable()
      // Paisa: the expense, then the month's total and limit when it was checked
      table.bigInteger('amount').notNullable()
      table.bigInteger('total').notNullable()
      table.bigInteger('limit_amount').notNullable()
      // YYYY-MM
      table.string('month', 7).notNullable()
      // Who entered the expense
      table
        .integer('created_by')
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.timestamp('created_at').notNullable()

      // One change never alerts twice for the same limit
      table.unique(['limit_check_id', 'category_id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
