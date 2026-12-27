import { BaseSchema } from '@adonisjs/lucid/schema'

/** Money lent to and borrowed from people outside the household */
export default class extends BaseSchema {
  protected tableName = 'loans'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.string('person', 100).notNullable()
      table.string('direction', 20).notNullable()
      // Paisa. What is still owed is this minus the repayments, never stored.
      table.bigInteger('amount').notNullable()
      // The day it was made
      table.date('date').notNullable()
      table.date('due_on').nullable()
      table.text('note').nullable()
      // Already part of the accounts' opening balances, so it has no entry
      table.boolean('predates_app').notNullable().defaultTo(false)
      table
        .integer('created_by')
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table.check("btrim(person) <> ''", [], 'loans_person_check')
      table.check("direction in ('lent', 'borrowed')", [], 'loans_direction_check')
      table.check('amount > 0', [], 'loans_amount_check')
      table.check('due_on >= date', [], 'loans_due_on_check')
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
