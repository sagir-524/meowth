import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * "household_members_leave" from "add_left_at_to_household_members", with or without
 * the shares of the person who leaves
 */
const leaveFunction = (alsoShares: boolean) => {
  const shares = `
        delete from loan_shares where id in (
          select id from loan_shares
          where household_id = new.household_id and user_id = new.user_id
          order by id for update
        );`

  return `create or replace function household_members_leave() returns trigger language plpgsql as $$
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
        );${alsoShares ? shares : ''}
        update users set current_household_id = null
          where id = new.user_id and current_household_id = new.household_id;

        return null;
      end $$`
}

/**
 * Who a loan is shared with: everyone in its household, now and later, or members
 * chosen by name. Without either it is shared with nobody, so every loan starts
 * private. A row also says whether that member may manage the loan.
 *
 * There is no column for whoever added the loan. They may have left, and a row that
 * names them would then be refused, so the service keeps them out of the rows. With
 * the household in the row, PostgreSQL itself makes sure that the loan and the
 * member are of the same one.
 */
export default class extends BaseSchema {
  protected tableName = 'loan_shares'

  async up() {
    this.schema.alterTable('loans', (table) => {
      table.boolean('shared_with_everyone').notNullable().defaultTo(false)
    })

    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.integer('loan_id').notNullable()
      table.integer('household_id').notNullable()
      table.integer('user_id').notNullable()
      table.boolean('can_manage').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table
        .foreign(['loan_id', 'household_id'], 'loan_shares_loan_foreign')
        .references(['id', 'household_id'])
        .inTable('loans')
        .onDelete('CASCADE')
      table
        .foreign(['household_id', 'user_id'], 'loan_shares_user_member_foreign')
        .references(['household_id', 'user_id'])
        .inTable('household_members')
        .onDelete('CASCADE')

      table.unique(['loan_id', 'user_id'])
      table.index(['household_id', 'user_id'])
    })

    // As for the other columns that name a member, see "refuse_former_members"
    this.schema.raw(
      `create trigger loan_shares_user_id_not_former
        before insert or update of household_id, user_id on loan_shares
        for each row execute function check_member_is_current(household_id, user_id)`
    )
    // A member's row stays when they leave, so the key above does not remove their
    // shares. Loans that they added stay shared with the others.
    this.schema.raw(leaveFunction(true))
  }

  async down() {
    this.schema.raw(leaveFunction(false))
    // Its trigger goes with it
    this.schema.dropTable(this.tableName)
    this.schema.alterTable('loans', (table) => {
      table.dropColumn('shared_with_everyone')
    })
  }
}
