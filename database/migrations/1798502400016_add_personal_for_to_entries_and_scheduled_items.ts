import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * An expense, and the plan of one, is the household's unless it was for one
 * person: "personal_for_id". PostgreSQL makes sure that the person is a member
 * of the household of the row, and that only an expense has one. Scheduled costs
 * are always expenses ("scheduled_items_kind_check"). Existing rows stay the
 * household's.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(
      `alter table transactions
        add column personal_for_id integer,
        add constraint transactions_personal_for_check
          check (personal_for_id is null or type = 'expense'),
        add constraint transactions_personal_for_member_foreign
          foreign key (household_id, personal_for_id)
          references household_members (household_id, user_id) on delete restrict`
    )
    this.schema.raw(
      `alter table scheduled_items
        add column personal_for_id integer,
        add constraint scheduled_items_personal_for_member_foreign
          foreign key (household_id, personal_for_id)
          references household_members (household_id, user_id) on delete restrict`
    )
  }

  /** Every cost is the household's again. The constraints go with their column. */
  async down() {
    this.schema.raw('alter table transactions drop column personal_for_id')
    this.schema.raw('alter table scheduled_items drop column personal_for_id')
  }
}
