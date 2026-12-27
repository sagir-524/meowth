import { BaseSchema } from '@adonisjs/lucid/schema'

/** Who belongs to which household. A person can be in several. */
export default class extends BaseSchema {
  protected tableName = 'household_members'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table
        .integer('household_id')
        .notNullable()
        .references('id')
        .inTable('households')
        .onDelete('CASCADE')
      table
        .integer('user_id')
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
        .index()
      table.timestamp('created_at').notNullable()

      // Other tables refer to this pair, to make sure that someone is a member
      table.unique(['household_id', 'user_id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
