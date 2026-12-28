import { BaseSchema } from '@adonisjs/lucid/schema'

type Reference = {
  table: string
  /** The column with the household, beside which the person is named */
  household: string
  person: string
  /** Changing it names the person anew, though the person stays the same */
  account?: string
  events?: string
}

const household = 'household_id'

/**
 * Every column that names a member of a household. A new one needs its trigger too,
 * which "tests/unit/member_references.spec.ts" sees to.
 */
const REFERENCES: Reference[] = [
  { table: 'transactions', household, person: 'created_by' },
  { table: 'transactions', household, person: 'from_owner_id', account: 'from_account_id' },
  { table: 'transactions', household, person: 'to_owner_id', account: 'to_account_id' },
  { table: 'transactions', household, person: 'personal_for_id' },
  { table: 'loans', household, person: 'created_by' },
  { table: 'scheduled_items', household, person: 'created_by' },
  { table: 'scheduled_items', household, person: 'account_owner_id', account: 'account_id' },
  { table: 'scheduled_items', household, person: 'personal_for_id' },
  { table: 'invitations', household, person: 'invited_by' },
  { table: 'account_permissions', household, person: 'owner_id', account: 'account_id' },
  { table: 'account_permissions', household, person: 'user_id' },
  { table: 'users', household: 'current_household_id', person: 'id' },
  // A new household gets its owner as a member right after it
  { table: 'households', household: 'id', person: 'owner_id', events: 'update' },
]

const nameOf = ({ table, person }: Reference) => `${table}_${person}_not_former`

/**
 * Nobody may be named in a household that they have left, but for the rows that
 * named them before. The foreign keys to "household_members" let it pass, as the row
 * is still there.
 *
 * The triggers lock the member "for share", as the foreign keys lock only against a
 * change of the key, which leaving is not. So either whoever leaves waits for the row
 * that is being saved, or that row waits here, and then sees that they have left.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(
      `create or replace function refuse_former_member(
        household integer, person integer, in_table text, in_column text
      ) returns void language plpgsql as $$
      declare
        ended timestamptz;
      begin
        -- Someone who never was a member is refused by the foreign key
        select left_at into ended from household_members
          where household_id = household and user_id = person
          for share;
        if ended is not null then
          raise exception 'This person has left the household'
            using errcode = 'check_violation', constraint = 'household_members_not_former',
              table = in_table, column = in_column;
        end if;
      end $$`
    )

    // Its arguments: the column of the household, that of the person, and others that
    // count as naming them. A row that keeps all of these is let through.
    this.schema.raw(
      `create or replace function check_member_is_current() returns trigger language plpgsql as $$
      declare
        after jsonb := to_jsonb(new);
        before jsonb;
        changed boolean := tg_op = 'INSERT';
        name text;
      begin
        if tg_op = 'UPDATE' then
          before := to_jsonb(old);
          foreach name in array tg_argv loop
            changed := changed or (after -> name) is distinct from (before -> name);
          end loop;
        end if;
        if changed and num_nulls(after ->> tg_argv[0], after ->> tg_argv[1]) = 0 then
          perform refuse_former_member(
            (after ->> tg_argv[0])::integer, (after ->> tg_argv[1])::integer,
            tg_table_name, tg_argv[1]
          );
        end if;

        return new;
      end $$`
    )
    for (const reference of REFERENCES) {
      const { table, person, account, events = 'insert or update' } = reference
      const columns = [reference.household, person, ...(account ? [account] : [])]
      this.schema.raw(
        `create trigger ${nameOf(reference)} before ${events} of ${columns.join(', ')} on ${table}
          for each row execute function check_member_is_current(${columns.join(', ')})`
      )
    }

    // A file has its household from its entry
    this.schema.raw(
      `create or replace function check_uploader_is_current() returns trigger language plpgsql as $$
      begin
        if tg_op = 'UPDATE' and new.transaction_id = old.transaction_id
          and new.uploaded_by = old.uploaded_by then
          return new;
        end if;
        perform refuse_former_member(
          (select household_id from transactions where id = new.transaction_id),
          new.uploaded_by, tg_table_name, 'uploaded_by'
        );

        return new;
      end $$`
    )
    this.schema.raw(
      `create trigger attachments_uploaded_by_not_former
        before insert or update of transaction_id, uploaded_by on attachments
        for each row execute function check_uploader_is_current()`
    )
  }

  async down() {
    this.schema.raw('drop trigger attachments_uploaded_by_not_former on attachments')
    this.schema.raw('drop function check_uploader_is_current()')
    for (const reference of REFERENCES) {
      this.schema.raw(`drop trigger ${nameOf(reference)} on ${reference.table}`)
    }
    this.schema.raw('drop function check_member_is_current()')
    this.schema.raw('drop function refuse_former_member(integer, integer, text, text)')
  }
}
