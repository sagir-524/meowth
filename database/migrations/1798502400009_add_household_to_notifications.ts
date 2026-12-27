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

/** What each kind has. Only card reminders are about a person, so they have no household. */
const shape = ({ withHousehold }: { withHousehold: boolean }) => {
  const household = withHousehold ? ['household_id'] : []
  const list = (...columns: string[]) => columns.join(', ')

  return `alter table notifications add constraint notifications_shape_check check (
    case kind
      when 'limit' then
        num_nulls(${list(...household, ...LIMIT_COLUMNS)}) = 0
        and num_nonnulls(scheduled_item_id, account_id, name, due_on, made_on) = 0
      when 'cost_due' then
        num_nulls(${list(...household, 'name', 'due_on', 'made_on')}) = 0
        and num_nonnulls(${list('account_id', ...LIMIT_COLUMNS, ...LIMIT_LINKS)}) = 0
      when 'card_due' then
        num_nulls(name, due_on, made_on) = 0
        and num_nonnulls(
          ${list(...household, 'scheduled_item_id', ...LIMIT_COLUMNS, ...LIMIT_LINKS)}
        ) = 0
      else false
    end
  )`
}

/**
 * Limit alerts and reminders of scheduled costs belong to a household, and only
 * its members get them. A card belongs to a person, and so do its reminders.
 * PostgreSQL makes sure that the expense, category or cost is the household's.
 */
export default class extends BaseSchema {
  protected tableName = 'notifications'

  async up() {
    this.schema.raw('alter table notifications drop constraint notifications_shape_check')
    this.schema.alterTable(this.tableName, (table) => {
      table
        .integer('household_id')
        .nullable()
        .references('id')
        .inTable('households')
        .onDelete('CASCADE')
        .index()
    })

    // The household is that of the expense, the category or the cost. When all of
    // them are gone, it can only be told if there is just one household.
    this.schema.raw(
      `update notifications set household_id = coalesce(
          (select household_id from transactions where id = transaction_id),
          (select household_id from categories where id = category_id),
          (select household_id from scheduled_items where id = scheduled_item_id),
          (select min(id) from households having count(*) = 1)
        )
        where kind <> 'card_due'`
    )
    // Otherwise nobody can tell whose the alert is, so it is deleted. The same
    // goes for a reminder of a card that is gone, as it does not say whose it was.
    this.schema.raw(
      `delete from notifications
        where (kind <> 'card_due' and household_id is null)
          or (kind = 'card_due' and account_id is null)`
    )
    // Until now, everyone got everything. Alerts of a household stay with its
    // members, and a card's with its owner.
    this.schema.raw(
      `delete from notification_recipients as recipients
        using notifications
        where notifications.id = recipients.notification_id
          and not exists (
            select 1 from household_members as members
            where members.household_id = notifications.household_id
              and members.user_id = recipients.user_id
          )
          and not exists (
            select 1 from accounts
            where notifications.kind = 'card_due'
              and accounts.id = notifications.account_id
              and accounts.user_id = recipients.user_id
          )`
    )
    // What is yet to be sent goes only to devices of those who still have it
    this.schema.raw(
      `delete from push_deliveries as deliveries
        using push_subscriptions as subscriptions
        where subscriptions.id = deliveries.push_subscription_id
          and not exists (
            select 1 from notification_recipients as recipients
            where recipients.notification_id = deliveries.notification_id
              and recipients.user_id = subscriptions.user_id
          )`
    )

    this.schema.raw(shape({ withHousehold: true }))
    // Deleting one of them clears only the link, not the household
    this.schema.raw(
      `alter table notifications
        drop constraint notifications_transaction_id_foreign,
        add constraint notifications_transaction_id_foreign
          foreign key (transaction_id, household_id)
          references transactions (id, household_id) on delete set null (transaction_id),
        drop constraint notifications_category_id_foreign,
        add constraint notifications_category_id_foreign
          foreign key (category_id, household_id)
          references categories (id, household_id) on delete set null (category_id),
        drop constraint notifications_scheduled_item_id_foreign,
        add constraint notifications_scheduled_item_id_foreign
          foreign key (scheduled_item_id, household_id)
          references scheduled_items (id, household_id) on delete set null (scheduled_item_id)`
    )
    // To find who gets an alert, which was everyone until now
    this.schema.alterTable('notification_recipients', (table) => {
      table.index('notification_id')
    })
  }

  /** Alerts no longer say whose they are. Whoever has one keeps it. */
  async down() {
    this.schema.alterTable('notification_recipients', (table) => {
      table.dropIndex('notification_id')
    })
    this.schema.raw(
      `alter table notifications
        drop constraint notifications_shape_check,
        drop constraint notifications_transaction_id_foreign,
        drop constraint notifications_category_id_foreign,
        drop constraint notifications_scheduled_item_id_foreign,
        drop column household_id,
        add constraint notifications_transaction_id_foreign
          foreign key (transaction_id) references transactions (id) on delete set null,
        add constraint notifications_category_id_foreign
          foreign key (category_id) references categories (id) on delete set null,
        add constraint notifications_scheduled_item_id_foreign
          foreign key (scheduled_item_id) references scheduled_items (id) on delete set null`
    )
    this.schema.raw(shape({ withHousehold: false }))
  }
}
