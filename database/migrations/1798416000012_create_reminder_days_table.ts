import { BaseSchema } from '@adonisjs/lucid/schema'

/** The days whose reminders were made, so that no day has them twice */
export default class extends BaseSchema {
  protected tableName = 'reminder_days'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      // In Bangladesh
      table.date('day').notNullable().unique()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
