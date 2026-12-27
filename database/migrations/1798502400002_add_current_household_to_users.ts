import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * The household a person has open, which must be one of theirs. The people the
 * app already has shared everything, so they become one household.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('current_household_id').nullable()
    })
    // Only the household is cleared when a membership ends, not the person's id
    this.schema.raw(
      `alter table users add constraint users_current_household_foreign
        foreign key (current_household_id, id)
        references household_members (household_id, user_id)
        on delete set null (current_household_id)`
    )

    // Without users, "min" is null and nothing is added
    this.schema.raw(
      `insert into households (name, owner_id, created_at, updated_at)
        select 'Home', min(id), now(), now() from users having min(id) is not null`
    )
    this.schema.raw(
      `insert into household_members (household_id, user_id, created_at)
        select households.id, users.id, now() from households cross join users
        order by users.id`
    )
    this.schema.raw('update users set current_household_id = (select id from households)')
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      // Its foreign key goes with it
      table.dropColumn('current_household_id')
    })
  }
}
