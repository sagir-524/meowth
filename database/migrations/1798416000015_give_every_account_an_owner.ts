import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Every account, not only cash, belongs to the person who added it, and a
 * person can have several cash accounts. It fails when an account has no owner,
 * because nobody can tell whose it is.
 */
export default class extends BaseSchema {
  protected tableName = 'accounts'

  async up() {
    this.schema.raw('drop index accounts_active_cash_owner_unique')
    this.schema.alterTable(this.tableName, (table) => {
      table.dropChecks(['accounts_owner_check'])
      table.dropNullable('user_id')
    })
  }

  /** Accounts other than cash lose their owner, which they could not have before */
  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.setNullable('user_id')
    })
    this.schema.raw("update accounts set user_id = null where type <> 'cash'")
    this.schema.alterTable(this.tableName, (table) => {
      table.check("user_id is null or type = 'cash'", [], 'accounts_owner_check')
    })
    this.schema.raw(
      "create unique index accounts_active_cash_owner_unique on accounts (user_id) where type = 'cash' and archived_at is null"
    )
  }
}
