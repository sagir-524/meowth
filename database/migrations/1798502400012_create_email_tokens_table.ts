import { BaseSchema } from '@adonisjs/lucid/schema'

/** Links sent by email. Written only by app/services/auth/email_token_service.ts. */
export default class extends BaseSchema {
  protected tableName = 'email_tokens'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.integer('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE')
      table.string('purpose', 20).notNullable()
      // The address it was sent to, which is all it can prove
      table.string('email', 254).notNullable()
      // SHA-256 of the token, which only the mail has
      table.string('hash', 64).notNullable().unique()
      table.timestamp('expires_at').notNullable()
      table.timestamp('used_at').nullable()
      table.timestamp('created_at').notNullable()

      table.check("purpose in ('verify_email', 'reset_password')", [], 'email_tokens_purpose_check')

      // A newer link takes the place of the one before
      table.unique(['user_id', 'purpose'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
