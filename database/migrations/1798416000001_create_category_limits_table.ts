import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'category_limits'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.integer('category_id').notNullable()
      // Always "expense", so that the foreign key refuses income categories
      table.string('kind', 20).notNullable().defaultTo('expense')
      // YYYY-MM. The default limit from this month until the next row, if any.
      table.string('from_month', 7).notNullable()
      // Paisa. Null means no limit.
      table.bigInteger('amount').nullable()

      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      // Limits go with their category, which can only be deleted if never used
      table
        .foreign(['category_id', 'kind'])
        .references(['id', 'kind'])
        .inTable('categories')
        .onDelete('CASCADE')
      table.unique(['category_id', 'from_month'])

      table.check("kind = 'expense'", [], 'category_limits_kind_check')
      table.check('amount > 0', [], 'category_limits_amount_check')
      table.check(
        "from_month ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'",
        [],
        'category_limits_month_check'
      )
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
