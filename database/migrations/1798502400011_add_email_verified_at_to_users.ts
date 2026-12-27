import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * When someone proved that their email address is theirs. Whoever runs the
 * server made all accounts so far, and vouches for them.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.timestamp('email_verified_at').nullable()
    })
    this.schema.raw('update users set email_verified_at = now()')
  }

  /**
   * Accounts that never proved their address go too. The version before this one
   * would let them in, and coming back to this one would take them for verified.
   * They could do nothing yet, so there is nothing to lose: they register again.
   * Should one have something of their own all the same, they stay.
   */
  async down() {
    this.schema.raw(
      `delete from users where email_verified_at is null
        and not exists (select from household_members where user_id = users.id)
        and not exists (select from accounts where user_id = users.id)
        and not exists (select from savings_targets where user_id = users.id)`
    )
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('email_verified_at')
    })
  }
}
