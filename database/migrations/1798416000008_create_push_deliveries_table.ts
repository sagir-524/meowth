import { BaseSchema } from '@adonisjs/lucid/schema'

/** What is still to be sent. A row is deleted once its device has the alert. */
export default class extends BaseSchema {
  protected tableName = 'push_deliveries'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table
        .integer('notification_id')
        .notNullable()
        .references('id')
        .inTable('notifications')
        .onDelete('CASCADE')
      table
        .integer('push_subscription_id')
        .notNullable()
        .references('id')
        .inTable('push_subscriptions')
        .onDelete('CASCADE')
        .index()
      table.integer('attempts').notNullable().defaultTo(0)
      // Also moved ahead while a worker is sending it
      table.timestamp('next_attempt_at').notNullable()
      // Too old to send from then on
      table.timestamp('expires_at').notNullable()

      table.unique(['notification_id', 'push_subscription_id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
