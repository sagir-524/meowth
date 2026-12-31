import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Invitations to a household, by email address. Whether an address has an
 * account is not stored. Written only by app/services/households/invitation_service.ts.
 */
export default class extends BaseSchema {
  protected tableName = 'invitations'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table
        .integer('household_id')
        .notNullable()
        .references('id')
        .inTable('households')
        .onDelete('CASCADE')
      // As the emails of users are stored, which this is compared with
      table.string('email', 254).notNullable().index()
      // SHA-256 of the token, which only the mail has
      table.string('hash', 64).notNullable().unique()
      table.integer('invited_by').notNullable()
      table.timestamp('expires_at').notNullable()
      // How it ended, and when. An expired one that nobody answered has neither.
      table.string('outcome', 20).nullable()
      table.timestamp('closed_at').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table.check(
        "outcome in ('accepted', 'declined', 'cancelled')",
        [],
        'invitations_outcome_check'
      )
      table.check('(outcome is null) = (closed_at is null)', [], 'invitations_closed_at_check')
      // Only a member can invite, and their invitations go when they do
      table
        .foreign(['household_id', 'invited_by'], 'invitations_inviter_foreign')
        .references(['household_id', 'user_id'])
        .inTable('household_members')
        .onDelete('CASCADE')
    })

    // An expired one counts as well, as PostgreSQL cannot compare with the time of
    // day here. Inviting the address again renews it.
    this.schema.raw(
      'create unique index invitations_open_unique on invitations (household_id, email) where outcome is null'
    )
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
