import { BaseSchema } from '@adonisjs/lucid/schema'

const LIMIT_COLUMNS = [
  'category_name',
  'expense_category_name',
  'total',
  'limit_amount',
  'month',
  'created_by',
]
const LIMIT_LINKS = ['limit_check_id', 'transaction_id', 'category_id']

/** Notifications are no longer only limit alerts: some remind of a payment that is due */
export default class extends BaseSchema {
  protected tableName = 'notifications'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      // The default is for the rows that exist, and is dropped below
      table.string('kind', 20).notNullable().defaultTo('limit')

      // A reminder outlives both, so what its text needs is copied below
      table
        .integer('scheduled_item_id')
        .nullable()
        .references('id')
        .inTable('scheduled_items')
        .onDelete('SET NULL')
        .index()
      // The card whose bill is due
      table
        .integer('account_id')
        .nullable()
        .references('id')
        .inTable('accounts')
        .onDelete('SET NULL')
        .index()
      // Of the scheduled item or the card
      table.string('name', 100).nullable()
      table.date('due_on').nullable()
      // The day of the reminder, which decides between "tomorrow" and "today"
      table.date('made_on').nullable()

      for (const column of LIMIT_COLUMNS) table.setNullable(column)
    })

    this.schema.raw('alter table notifications alter column kind drop default')
    this.schema.raw(`
      alter table notifications add constraint notifications_shape_check check (
        case kind
          when 'limit' then
            num_nulls(${LIMIT_COLUMNS.join(', ')}) = 0
            and num_nonnulls(scheduled_item_id, account_id, name, due_on, made_on) = 0
          when 'cost_due' then
            num_nulls(name, due_on, made_on) = 0
            and num_nonnulls(account_id, ${[...LIMIT_COLUMNS, ...LIMIT_LINKS].join(', ')}) = 0
          when 'card_due' then
            num_nulls(name, due_on, made_on) = 0
            and num_nonnulls(scheduled_item_id, ${[...LIMIT_COLUMNS, ...LIMIT_LINKS].join(', ')}) = 0
          else false
        end
      )
    `)
  }

  /** Reminders do not fit the old table, so they are removed */
  async down() {
    this.schema.raw("delete from notifications where kind <> 'limit'")
    this.schema.raw('alter table notifications drop constraint notifications_shape_check')
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumns('kind', 'scheduled_item_id', 'account_id', 'name', 'due_on', 'made_on')
      for (const column of LIMIT_COLUMNS) table.dropNullable(column)
    })
  }
}
