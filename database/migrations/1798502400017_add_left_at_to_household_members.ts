import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Someone who left a household keeps their row there, so that old entries still name
 * a real person. "left_at" is null for current members. As the row stays, none of the
 * foreign keys that delete or refuse with it do anything when a person leaves, so
 * PostgreSQL gets triggers for what they did.
 *
 * This one is about what ends with the membership: every right on an account, given
 * or received, and the household being the one they have open. The owner cannot
 * leave. The next migration keeps new rows from naming a former member.
 */
export default class extends BaseSchema {
  protected tableName = 'household_members'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.timestamp('left_at').nullable()
    })

    // After the update, which has waited for everyone who locked the member "for
    // share". Each statement in here sees what those have committed. The rows are
    // locked by id, so that two people who leave cannot block each other. "or
    // replace", because dropping all tables leaves functions behind.
    this.schema.raw(
      `create or replace function household_members_leave() returns trigger language plpgsql as $$
      begin
        if exists (
          select 1 from households where id = new.household_id and owner_id = new.user_id
        ) then
          raise exception 'The owner of a household cannot leave it'
            using errcode = 'check_violation', constraint = 'household_members_owner_stays',
              table = 'household_members';
        end if;

        delete from account_permissions where id in (
          select id from account_permissions
          where household_id = new.household_id and new.user_id in (owner_id, user_id)
          order by id for update
        );
        update users set current_household_id = null
          where id = new.user_id and current_household_id = new.household_id;

        return null;
      end $$`
    )
    this.schema.raw(
      `create trigger household_members_leave after update of left_at on household_members
        for each row when (old.left_at is null and new.left_at is not null)
        execute function household_members_leave()`
    )
  }

  /**
   * Everyone who ever was a member is one again: old entries refer to their rows, so
   * those cannot go. The rights they had do not come back.
   */
  async down() {
    this.schema.raw('drop trigger household_members_leave on household_members')
    this.schema.raw('drop function household_members_leave()')
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('left_at')
    })
  }
}
