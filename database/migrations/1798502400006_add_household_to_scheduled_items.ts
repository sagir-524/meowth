import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Scheduled costs belong to a household, and so do their payments. PostgreSQL
 * makes sure that the category is the household's, that the owner of the account
 * and whoever added the cost are members, and that a cost is only paid by an
 * expense of its own household.
 */
export default class extends BaseSchema {
  protected tableName = 'scheduled_items'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('household_id').nullable()
      table.integer('account_owner_id').nullable()
    })
    this.schema.alterTable('scheduled_payments', (table) => {
      table.integer('household_id').nullable()
    })

    // A cost is in the household of its category. Until now, a person of another
    // household could change it, and give it their own category. What no longer
    // fits is corrected below. In a database with one household, all of it fits.
    this.schema.raw(
      `update scheduled_items set household_id =
        (select household_id from categories where id = category_id)`
    )
    // The usual account is only a suggestion, so one of a non-member is cleared
    this.schema.raw(
      `update scheduled_items set account_id = null
        where not exists (
          select 1 from accounts
          join household_members as members using (user_id)
          where accounts.id = account_id and members.household_id = scheduled_items.household_id
        )`
    )
    this.schema.raw(
      `update scheduled_items set account_owner_id =
        (select user_id from accounts where id = account_id)`
    )
    // Added by a non-member: it becomes that of the one who joined first
    this.schema.raw(
      `update scheduled_items set created_by = (
          select user_id from household_members as members
          where members.household_id = scheduled_items.household_id
          order by members.id limit 1
        )
        where not exists (
          select 1 from household_members as members
          where members.household_id = scheduled_items.household_id
            and members.user_id = created_by
        )`
    )
    // Paid in another household: the expense stays there, without the link. The
    // schedule then starts at the next due date, so that no paid date is due again.
    this.schema.raw(
      `with elsewhere as (
          delete from scheduled_payments as payments
          using scheduled_items as items, transactions
          where items.id = payments.scheduled_item_id
            and transactions.id = payments.transaction_id
            and transactions.household_id <> items.household_id
          returning items.id
        )
        update scheduled_items set anchor_on = next_due_on
        where next_due_on is not null and id in (select id from elsewhere)`
    )
    this.schema.raw(
      `update scheduled_payments set household_id =
        (select household_id from scheduled_items where id = scheduled_item_id)`
    )

    // "created_by" keeps the key it has
    this.schema.raw(
      `alter table scheduled_items
        alter column household_id set not null,
        -- A foreign key with a null in it is not checked, so neither may be missing alone
        add constraint scheduled_items_account_owner_check
          check ((account_id is null) = (account_owner_id is null)),
        -- For rows elsewhere that must be in the household of the cost
        add constraint scheduled_items_id_household_id_unique unique (id, household_id),
        -- Of the household, and still an expense category
        drop constraint scheduled_items_category_id_kind_foreign,
        add constraint scheduled_items_category_id_kind_foreign
          foreign key (category_id, household_id, kind)
          references categories (id, household_id, kind) on delete restrict,
        -- Deleting the account clears it together with its owner
        drop constraint scheduled_items_account_id_foreign,
        add constraint scheduled_items_account_id_foreign
          foreign key (account_id, account_owner_id)
          references accounts (id, user_id) on delete set null (account_id, account_owner_id),
        add constraint scheduled_items_account_owner_member_foreign
          foreign key (household_id, account_owner_id)
          references household_members (household_id, user_id) on delete restrict,
        add constraint scheduled_items_creator_member_foreign
          foreign key (household_id, created_by)
          references household_members (household_id, user_id) on delete restrict`
    )
    this.schema.raw(
      `alter table transactions
        add constraint transactions_id_household_id_unique unique (id, household_id)`
    )
    this.schema.raw(
      `alter table scheduled_payments
        alter column household_id set not null,
        drop constraint scheduled_payments_scheduled_item_id_foreign,
        add constraint scheduled_payments_scheduled_item_id_foreign
          foreign key (scheduled_item_id, household_id)
          references scheduled_items (id, household_id) on delete cascade,
        drop constraint scheduled_payments_transaction_id_foreign,
        add constraint scheduled_payments_transaction_id_foreign
          foreign key (transaction_id, household_id)
          references transactions (id, household_id) on delete restrict`
    )

    this.schema.alterTable(this.tableName, (table) => {
      table.index(['household_id', 'next_due_on'])
    })
  }

  /** Everyone shares all scheduled costs again, whichever household they were made in */
  async down() {
    this.schema.raw(
      `alter table scheduled_payments
        drop constraint scheduled_payments_scheduled_item_id_foreign,
        drop constraint scheduled_payments_transaction_id_foreign,
        drop column household_id,
        add constraint scheduled_payments_scheduled_item_id_foreign
          foreign key (scheduled_item_id) references scheduled_items (id) on delete cascade,
        add constraint scheduled_payments_transaction_id_foreign
          foreign key (transaction_id) references transactions (id) on delete restrict`
    )
    this.schema.raw('alter table transactions drop constraint transactions_id_household_id_unique')
    // The index by household goes with its column
    this.schema.raw(
      `alter table scheduled_items
        drop constraint scheduled_items_category_id_kind_foreign,
        drop constraint scheduled_items_account_id_foreign,
        drop constraint scheduled_items_account_owner_member_foreign,
        drop constraint scheduled_items_creator_member_foreign,
        drop constraint scheduled_items_account_owner_check,
        drop constraint scheduled_items_id_household_id_unique,
        drop column household_id,
        drop column account_owner_id,
        add constraint scheduled_items_category_id_kind_foreign
          foreign key (category_id, kind) references categories (id, kind) on delete restrict,
        add constraint scheduled_items_account_id_foreign
          foreign key (account_id) references accounts (id) on delete set null`
    )
  }
}
