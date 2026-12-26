import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'savings_targets'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      // YYYY-MM. The household's target from this month until the next row, if any.
      table.string('from_month', 7).notNullable().unique()
      // Paisa. Null means no target.
      table.bigInteger('amount').nullable()

      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table.check('amount > 0', [], 'savings_targets_amount_check')
      table.check(
        "from_month ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'",
        [],
        'savings_targets_month_check'
      )
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
