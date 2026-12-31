import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Addresses that OneSignal still has to forget. A row is deleted once it has. It names
 * no person, as nobody is left to name. Written only by app/services/mail/onesignal_removal_service.ts.
 */
export default class extends BaseSchema {
  protected tableName = 'onesignal_removals'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      // Made once and kept for every try, so that a try after a stop is about the same one
      table.uuid('external_id').notNullable().unique()
      // Encrypted with the key of the app
      table.text('address').notNullable()
      table.integer('attempts').notNullable().defaultTo(0)
      table.timestamp('next_attempt_at').notNullable().index()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
