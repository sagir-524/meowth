import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Loans belong to a household. PostgreSQL makes sure that whoever added one is a
 * member, and that its entries are of the same household.
 */
export default class extends BaseSchema {
  protected tableName = 'loans'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('household_id').nullable()
    })

    // A loan is in the household of its entries, which are all in one. Without
    // entries, which only a loan from before the app can be, it goes to the
    // household that whoever added it joined first.
    this.schema.raw(
      `update loans set household_id = coalesce(
        (select min(household_id) from transactions where loan_id = loans.id),
        (select household_id from household_members as members
          where members.user_id = loans.created_by order by members.id limit 1)
      )`
    )
    // Everyone who could add one has a household. Any other loan is private to
    // someone, so it is not given to a household they are not in.
    this.schema.raw(
      `do $$
      begin
        if exists (select 1 from loans where household_id is null) then
          raise exception 'Cannot tell which household the loans belong to. Whoever added one without entries has no household';
        end if;
      end $$`
    )
    // Added by a non-member and repaid by a member: it becomes that of the one
    // who joined first
    this.schema.raw(
      `update loans set created_by = (
          select user_id from household_members as members
          where members.household_id = loans.household_id
          order by members.id limit 1
        )
        where not exists (
          select 1 from household_members as members
          where members.household_id = loans.household_id and members.user_id = created_by
        )`
    )

    // "created_by" keeps the key it has
    this.schema.raw(
      `alter table loans
        alter column household_id set not null,
        -- For its entries, which must be in the same household
        add constraint loans_id_household_id_unique unique (id, household_id),
        add constraint loans_creator_member_foreign
          foreign key (household_id, created_by)
          references household_members (household_id, user_id) on delete restrict`
    )
    this.schema.raw(
      `alter table transactions
        drop constraint transactions_loan_id_foreign,
        add constraint transactions_loan_id_foreign
          foreign key (loan_id, household_id)
          references loans (id, household_id) on delete restrict`
    )

    this.schema.alterTable(this.tableName, (table) => {
      table.index('household_id')
    })
  }

  /** Everyone shares all loans again, whichever household they were made in */
  async down() {
    this.schema.raw(
      `alter table transactions
        drop constraint transactions_loan_id_foreign,
        add constraint transactions_loan_id_foreign
          foreign key (loan_id) references loans (id) on delete restrict`
    )
    // Its index goes with the column
    this.schema.raw(
      `alter table loans
        drop constraint loans_creator_member_foreign,
        drop constraint loans_id_household_id_unique,
        drop column household_id`
    )
  }
}
