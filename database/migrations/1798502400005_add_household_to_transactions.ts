import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Entries belong to a household. Accounts do not, so an entry also has the
 * owners of its accounts. With those, PostgreSQL itself makes sure that the
 * category is the household's, and that the owners and whoever entered it are
 * members.
 */
export default class extends BaseSchema {
  protected tableName = 'transactions'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('household_id').nullable()
      table.integer('from_owner_id').nullable()
      table.integer('to_owner_id').nullable()
    })

    // Until now everyone shared all entries, which are those of the one
    // household. If its members do not include an owner or a creator, the
    // foreign keys below refuse, and nothing is changed.
    this.schema.raw(
      `do $$
      begin
        if exists (select 1 from transactions) and (select count(*) from households) <> 1 then
          raise exception 'Cannot tell which household the entries belong to. This needs exactly one household, or no entries';
        end if;
      end $$`
    )
    this.schema.raw(
      `update transactions set
        household_id = (select id from households),
        from_owner_id = (select user_id from accounts where id = from_account_id),
        to_owner_id = (select user_id from accounts where id = to_account_id)`
    )

    // "created_by" and "loan_id" keep the keys they have
    this.schema.raw(
      `alter table transactions
        alter column household_id set not null,
        -- A foreign key with a null in it is not checked, so neither may be missing alone
        add constraint transactions_from_owner_check
          check ((from_account_id is null) = (from_owner_id is null)),
        add constraint transactions_to_owner_check
          check ((to_account_id is null) = (to_owner_id is null)),
        drop constraint transactions_from_account_id_foreign,
        add constraint transactions_from_account_id_foreign
          foreign key (from_account_id, from_owner_id)
          references accounts (id, user_id) on delete restrict,
        drop constraint transactions_to_account_id_foreign,
        add constraint transactions_to_account_id_foreign
          foreign key (to_account_id, to_owner_id)
          references accounts (id, user_id) on delete restrict,
        add constraint transactions_from_owner_member_foreign
          foreign key (household_id, from_owner_id)
          references household_members (household_id, user_id) on delete restrict,
        add constraint transactions_to_owner_member_foreign
          foreign key (household_id, to_owner_id)
          references household_members (household_id, user_id) on delete restrict,
        add constraint transactions_creator_member_foreign
          foreign key (household_id, created_by)
          references household_members (household_id, user_id) on delete restrict,
        -- Of the household, and still of the kind that the type needs
        drop constraint transactions_category_id_type_foreign,
        add constraint transactions_category_id_type_foreign
          foreign key (category_id, household_id, type)
          references categories (id, household_id, kind) on delete restrict`
    )

    // Lists and month totals always name the household. The indexes by account
    // stay, because a balance counts all households, and so does the one by
    // category, which is in one household only.
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['date', 'id'])
      table.index(['household_id', 'date', 'id'])
    })
  }

  /** Everyone shares all entries again, whichever household they were made in */
  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['household_id', 'date', 'id'])
      table.index(['date', 'id'])
    })
    this.schema.raw(
      `alter table transactions
        drop constraint transactions_category_id_type_foreign,
        drop constraint transactions_from_account_id_foreign,
        drop constraint transactions_to_account_id_foreign,
        drop constraint transactions_from_owner_member_foreign,
        drop constraint transactions_to_owner_member_foreign,
        drop constraint transactions_creator_member_foreign,
        drop constraint transactions_from_owner_check,
        drop constraint transactions_to_owner_check,
        drop column household_id,
        drop column from_owner_id,
        drop column to_owner_id,
        add constraint transactions_category_id_type_foreign
          foreign key (category_id, type) references categories (id, kind) on delete restrict,
        add constraint transactions_from_account_id_foreign
          foreign key (from_account_id) references accounts (id) on delete restrict,
        add constraint transactions_to_account_id_foreign
          foreign key (to_account_id) references accounts (id) on delete restrict`
    )
  }
}
