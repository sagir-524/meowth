import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'push_subscriptions'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table
        .integer('user_id')
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
        .index()
      // Whoever knows the address and keys can reach the device, so keep them out
      // of logs and pages
      table.string('endpoint', 2000).notNullable().unique()
      table.string('p256dh', 100).notNullable()
      table.string('auth', 30).notNullable()
      table.timestamp('created_at').notNullable()
      // When the push service last accepted a message for it
      table.timestamp('last_used_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
