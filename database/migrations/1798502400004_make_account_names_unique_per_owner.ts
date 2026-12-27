import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * An account belongs to a person, who uses it in all their households, so it
 * gets no household of its own. Its name only has to differ from the other
 * active accounts of that person: nobody knows those of strangers.
 */
export default class extends BaseSchema {
  protected tableName = 'accounts'

  async up() {
    this.schema.raw('drop index accounts_active_name_unique')
    this.schema.raw(
      'create unique index accounts_active_name_unique on accounts (user_id, lower(name)) where archived_at is null'
    )

    // For entries, which name the owner beside the account. The owner comes
    // first, so that it also finds the accounts of a person.
    this.schema.raw(
      'alter table accounts add constraint accounts_user_id_id_unique unique (user_id, id)'
    )

    // Once there are entries their foreign keys see to this, but an account
    // without any must not change hands either. "or replace", because dropping
    // all tables leaves functions behind.
    this.schema.raw(
      `create or replace function accounts_keep_owner() returns trigger language plpgsql as $$
      begin
        raise exception 'The owner of an account never changes'
          using errcode = 'check_violation', constraint = 'accounts_owner_unchanged', table = 'accounts';
      end $$`
    )
    this.schema.raw(
      `create trigger accounts_owner_unchanged before update of user_id on accounts
        for each row when (old.user_id is distinct from new.user_id)
        execute function accounts_keep_owner()`
    )
  }

  /**
   * Names are unique among everyone again, so where two owners use the same one,
   * the oldest account keeps it and the others get a number, as cash accounts
   * do ("City Bank 2"). Archiving them instead would hide their money.
   */
  async down() {
    this.schema.raw('drop trigger accounts_owner_unchanged on accounts')
    this.schema.raw('drop function accounts_keep_owner()')
    this.schema.raw('alter table accounts drop constraint accounts_user_id_id_unique')
    this.schema.raw('drop index accounts_active_name_unique')

    this.schema.raw(
      `do $$
      declare
        repeated record;
        number integer;
        candidate text;
      begin
        for repeated in
          select id, name from accounts
          where archived_at is null and exists (
            select 1 from accounts as older
            where older.archived_at is null
              and older.id < accounts.id
              and lower(older.name) = lower(accounts.name)
          )
          order by id
        loop
          number := 2;
          loop
            -- The column holds 100 characters
            candidate := left(repeated.name, 90) || ' ' || number;
            exit when not exists (
              select 1 from accounts
              where archived_at is null and lower(name) = lower(candidate)
            );
            number := number + 1;
          end loop;
          update accounts set name = candidate where id = repeated.id;
        end loop;
      end $$`
    )
    this.schema.raw(
      'create unique index accounts_active_name_unique on accounts (lower(name)) where archived_at is null'
    )
  }
}
