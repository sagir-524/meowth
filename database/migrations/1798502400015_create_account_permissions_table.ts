import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * What the owner of an account lets another member of a household do with it.
 * Without a row that is nothing, so every account starts private. Read and
 * written only by app/services/access/account_sharing_service.ts.
 *
 * The row has the owner of the account beside it, as entries do. With that,
 * PostgreSQL itself makes sure that both people are members of the household, and
 * that nobody has a row for their own account, on which they may do everything.
 */
export default class extends BaseSchema {
  protected tableName = 'account_permissions'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.integer('account_id').notNullable()
      table.integer('owner_id').notNullable()
      table.integer('household_id').notNullable()
      table.integer('user_id').notNullable()
      table.boolean('can_view').notNullable()
      table.boolean('can_spend').notNullable()
      table.boolean('can_manage').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table.check('user_id <> owner_id', [], 'account_permissions_not_owner_check')
      // Nothing allowed is the same as no row, so there is one way to say it
      table.check('can_view or can_spend or can_manage', [], 'account_permissions_some_check')

      table
        .foreign(['account_id', 'owner_id'], 'account_permissions_account_foreign')
        .references(['id', 'user_id'])
        .inTable('accounts')
        .onDelete('CASCADE')
      // The rows go when either of them leaves the household
      table
        .foreign(['household_id', 'owner_id'], 'account_permissions_owner_member_foreign')
        .references(['household_id', 'user_id'])
        .inTable('household_members')
        .onDelete('CASCADE')
      table
        .foreign(['household_id', 'user_id'], 'account_permissions_user_member_foreign')
        .references(['household_id', 'user_id'])
        .inTable('household_members')
        .onDelete('CASCADE')

      table.unique(['account_id', 'household_id', 'user_id'])
      table.index(['household_id', 'user_id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
