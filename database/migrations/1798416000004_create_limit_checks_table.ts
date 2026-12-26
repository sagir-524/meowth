import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'limit_checks'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      // A deleted expense needs no check
      table
        .integer('transaction_id')
        .notNullable()
        .references('id')
        .inTable('transactions')
        .onDelete('CASCADE')

      // The expense before the change, all null if it was not an expense then.
      // The category may be deleted later, so it is not a foreign key.
      table.bigInteger('previous_amount').nullable()
      table.integer('previous_category_id').nullable()
      // YYYY-MM
      table.string('previous_month', 7).nullable()

      table.timestamp('created_at').notNullable()
      // Null until the worker has checked the limits
      table.timestamp('done_at').nullable()

      table.check(
        'num_nonnulls(previous_amount, previous_category_id, previous_month) in (0, 3)',
        [],
        'limit_checks_previous_check'
      )
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
