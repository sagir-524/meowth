import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Tables with rows that belong to a person and to no household, and the column that
 * names them. All are emptied when the person deletes their login, but for "accounts"
 * and "household_members", whose rows old entries refer to.
 */
const PERSONAL = [
  ['accounts', 'user_id'],
  ['email_tokens', 'user_id'],
  ['household_members', 'user_id'],
  ['notification_recipients', 'user_id'],
  ['push_subscriptions', 'user_id'],
  ['remember_me_tokens', 'tokenable_id'],
  ['savings_targets', 'user_id'],
] as const

const nameOf = (table: string, column: string) => `${table}_${column}_not_deleted`

/**
 * Someone who deletes their login leaves a row that says nothing about them, as old
 * entries refer to it. It has no address, so that the address can register again, and
 * nothing can find it by one.
 *
 * It is final. PostgreSQL refuses any change of such a row, and new rows that belong to
 * the person, also from a request that was running while they deleted it: the triggers
 * lock the person "for share", so they wait for whoever deletes, and then see it.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.setNullable('email')
      table.timestamp('deleted_at').nullable()
    })
    this.schema.raw(
      `alter table users add constraint users_deleted_check check (
        case when deleted_at is null then email is not null
          else num_nonnulls(email, email_verified_at, current_household_id) = 0 end
      )`
    )

    this.schema.raw(
      `create or replace function refuse_deleted_person() returns trigger language plpgsql as $$
      declare
        ended timestamptz;
      begin
        if tg_table_name = 'users' then
          ended := old.deleted_at;
        else
          select deleted_at into ended from users
            where id = (to_jsonb(new) ->> tg_argv[0])::integer
            for share;
        end if;
        if ended is not null then
          raise exception 'This person has deleted their login'
            using errcode = 'check_violation', constraint = 'users_not_deleted',
              table = tg_table_name;
        end if;

        return new;
      end $$`
    )
    this.schema.raw(
      `create trigger users_deleted_stays before update on users
        for each row when (old.deleted_at is not null) execute function refuse_deleted_person()`
    )
    for (const [table, column] of PERSONAL) {
      this.schema.raw(
        `create trigger ${nameOf(table, column)} before insert or update of ${column} on ${table}
          for each row execute function refuse_deleted_person(${column})`
      )
    }
  }

  /** The rows of deleted people get an address that nobody can have */
  async down() {
    for (const [table, column] of PERSONAL) {
      this.schema.raw(`drop trigger ${nameOf(table, column)} on ${table}`)
    }
    this.schema.raw('drop trigger users_deleted_stays on users')
    this.schema.raw('drop function refuse_deleted_person()')
    this.schema.raw('alter table users drop constraint users_deleted_check')
    this.schema.raw(
      "update users set email = 'deleted-' || id || '@deleted.invalid' where email is null"
    )
    this.schema.alterTable('users', (table) => {
      table.dropColumn('deleted_at')
      table.dropNullable('email')
    })
  }
}
