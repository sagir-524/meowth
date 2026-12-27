import { BaseSchema } from '@adonisjs/lucid/schema'

/** A savings target belongs to a person, who has their own for each month */
export default class extends BaseSchema {
  protected tableName = 'savings_targets'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('user_id').nullable()
    })

    // The target that everyone shared goes to the first person. Without any,
    // there is nobody it could belong to.
    this.schema.raw('update savings_targets set user_id = (select min(id) from users)')
    this.schema.raw('delete from savings_targets where user_id is null')

    this.schema.raw(
      `alter table savings_targets
        alter column user_id set not null,
        add constraint savings_targets_user_id_foreign
          foreign key (user_id) references users (id) on delete cascade,
        drop constraint savings_targets_from_month_unique,
        add constraint savings_targets_user_id_from_month_unique unique (user_id, from_month)`
    )
  }

  /**
   * Everyone shares one target again, so only one person's can stay: that of the
   * first person who has any, with its whole history. Mixing the months of
   * several people would make a history that nobody set.
   */
  async down() {
    this.schema.raw(
      'delete from savings_targets where user_id <> (select min(user_id) from savings_targets)'
    )
    // Its key and foreign key go with the column
    this.schema.raw(
      `alter table savings_targets
        drop column user_id,
        add constraint savings_targets_from_month_unique unique (from_month)`
    )
  }
}
