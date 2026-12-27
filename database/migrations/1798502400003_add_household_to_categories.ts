import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Categories belong to a household, and their limits with them. A household's
 * categories are deleted with it, which entries and scheduled costs still
 * prevent for the ones they use.
 */
export default class extends BaseSchema {
  protected tableName = 'categories'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('household_id').nullable()
    })

    // Before households, everyone shared all categories, which are "Home"'s now.
    // Without anyone there is no household, and each new one gets its own.
    // Subcategories are deleted first, as they hold on to their parents.
    this.schema.raw(
      `do $$
      begin
        if (select count(*) from households) = 1 then
          update categories set household_id = (select id from households);
        elsif not exists (select 1 from households) and not exists (select 1 from users) then
          delete from categories where parent_id is not null;
          delete from categories;
        else
          raise exception 'Cannot tell which household the categories belong to. This needs one household, or no users and no household';
        end if;
      end $$`
    )

    this.schema.raw(
      `alter table categories
        alter column household_id set not null,
        add constraint categories_household_id_foreign
          foreign key (household_id) references households (id) on delete cascade,
        -- For rows elsewhere that must be in the category's household
        add constraint categories_id_household_id_unique unique (id, household_id),
        add constraint categories_id_household_id_kind_unique unique (id, household_id, kind),
        drop constraint categories_parent_id_kind_foreign,
        add constraint categories_parent_foreign
          foreign key (parent_id, household_id, kind)
          references categories (id, household_id, kind) on delete restrict,
        drop constraint categories_system_key_unique,
        add constraint categories_system_key_unique unique (household_id, system_key)`
    )

    this.schema.raw('drop index categories_active_name_unique')
    this.schema.raw(
      'create unique index categories_active_name_unique on categories (household_id, kind, parent_id, lower(name)) nulls not distinct where archived_at is null'
    )
  }

  /**
   * One set of categories for everyone again: the oldest household's. Those of
   * other households are deleted, unless entries or scheduled costs use them.
   * Built-in ones then move to the set that stays, and custom ones are kept
   * archived, which leaves their names out of the uniqueness check.
   */
  async down() {
    this.schema.raw(
      `create temporary table other_categories on commit drop as
        select id, system_key from categories
        where household_id <> (select min(id) from households)`
    )

    for (const table of ['transactions', 'scheduled_items']) {
      this.schema.raw(
        `update ${table} set category_id = kept.id
          from other_categories as other
          join categories as kept on kept.system_key = other.system_key
          where ${table}.category_id = other.id
            and kept.household_id = (select min(id) from households)`
      )
    }

    // A parent stays for the sake of a subcategory in use
    this.schema.raw(
      `create temporary table used_categories on commit drop as
        with used as (
          select category_id as id from transactions where category_id is not null
          union
          select category_id from scheduled_items
        )
        select id from used
        union
        select parent_id from categories join used using (id) where parent_id is not null`
    )
    this.schema.raw(
      `delete from categories
        where id in (select id from other_categories)
          and id not in (select id from used_categories)
          and parent_id is not null`
    )
    this.schema.raw(
      `delete from categories
        where id in (select id from other_categories)
          and id not in (select id from used_categories)`
    )
    // A built-in one can only be left if the oldest household lacks its key
    this.schema.raw(
      `update categories set archived_at = coalesce(archived_at, now())
        where id in (select id from other_categories) and system_key is null`
    )
    this.schema.raw('drop table other_categories')
    this.schema.raw('drop table used_categories')

    this.schema.raw('drop index categories_active_name_unique')
    this.schema.raw(
      `alter table categories
        drop constraint categories_parent_foreign,
        drop constraint categories_id_household_id_kind_unique,
        drop constraint categories_id_household_id_unique,
        drop constraint categories_system_key_unique,
        drop column household_id,
        add constraint categories_system_key_unique unique (system_key),
        add constraint categories_parent_id_kind_foreign
          foreign key (parent_id, kind) references categories (id, kind) on delete restrict`
    )
    this.schema.raw(
      'create unique index categories_active_name_unique on categories (kind, parent_id, lower(name)) nulls not distinct where archived_at is null'
    )

    // Gone if there was no household, and the app before this one expects them
    this.schema.raw(
      `insert into categories (system_key, name, kind, created_at, updated_at)
        select built_in.*, now(), now()
        from (values
          ('bank_charges', 'Bank charges', 'expense'),
          ('unrecorded_cash_expense', 'Unrecorded cash', 'expense'),
          ('unrecorded_cash_income', 'Unrecorded cash', 'income')
        ) as built_in (system_key, name, kind)
        where not exists (
          select 1 from categories where categories.system_key = built_in.system_key
        )`
    )
  }
}
