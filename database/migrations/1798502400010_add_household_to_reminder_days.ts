import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Each household has its own days whose reminders were made, so that one that
 * fails does not stop the others. Those without a household are the days of the
 * card reminders, which are about people.
 */
export default class extends BaseSchema {
  protected tableName = 'reminder_days'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table
        .integer('household_id')
        .nullable()
        .references('id')
        .inTable('households')
        .onDelete('CASCADE')
      table.dropUnique(['day'])
    })
    // One day for cards too, although they have no household
    this.schema.raw(
      `alter table reminder_days
        add constraint reminder_days_household_id_day_unique
          unique nulls not distinct (household_id, day)`
    )

    // A day that is done was done for every household and for the cards. So each
    // gets all of them, or it would repeat or skip reminders after the upgrade.
    this.schema.raw(
      `insert into reminder_days (household_id, day, created_at)
        select households.id, days.day, days.created_at
        from reminder_days as days cross join households
        order by days.day, households.id`
    )
  }

  /**
   * One day for all again. A day counts as done if it was for any of them, as a
   * reminder that is missed is better than all of them twice.
   */
  async down() {
    this.schema.raw(
      `delete from reminder_days as days using reminder_days as others
        where others.day = days.day and others.id < days.id`
    )
    // Its unique key and foreign key go with the column
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('household_id')
      table.unique(['day'])
    })
  }
}
