import { BaseSchema } from '@adonisjs/lucid/schema'

/** The columns of the kinds before, from "forget_people_in_notifications" */
const GONE = "person_name = 'Deleted person'"
const LIMIT = 'category_name, expense_category_name, total, limit_amount, month, created_by'
const LIMIT_LINKS = 'limit_check_id, transaction_id, category_id'
const REMINDER = 'name, due_on, made_on'
const INVITATION = 'household_name, person_name'

/** Both about a loan. "created_by" is who shared it, or who recorded the repayment. */
const LOAN_KINDS = ['loan_shared', 'loan_repaid']

const has = (column: string) => `(${column} is not null or ${GONE})`

/** With "loans", their two kinds are allowed, and no other kind has their columns */
const shape = (loans: boolean) => {
  const noLoan = loans ? ' and num_nonnulls(loan_id, outstanding) = 0' : ''
  const noOther = `num_nonnulls(amount, ${LIMIT}, ${LIMIT_LINKS}, ${REMINDER},
    scheduled_item_id, account_id) = 0${noLoan}`
  const noInvitation = `num_nonnulls(${INVITATION}, invitation_id, person_email) = 0`
  const loanCases = LOAN_KINDS.map(
    (kind) => `when '${kind}' then
        num_nulls(household_id, loan_id, name, amount, outstanding, created_by) = 0
        and num_nonnulls(category_name, expense_category_name, total, limit_amount, month,
          ${LIMIT_LINKS}, due_on, made_on, scheduled_item_id, account_id) = 0
        and ${noInvitation}`
  )

  return `alter table notifications add constraint notifications_shape_check check (
    coalesce(case kind
      when 'limit' then num_nulls(household_id, amount, ${LIMIT}) = 0
        and num_nonnulls(${REMINDER}, scheduled_item_id, account_id) = 0
        and ${noInvitation}${noLoan}
      when 'cost_due' then num_nulls(household_id, amount, ${REMINDER}) = 0
        and num_nonnulls(${LIMIT}, ${LIMIT_LINKS}, account_id) = 0 and ${noInvitation}${noLoan}
      when 'card_due' then num_nulls(amount, ${REMINDER}) = 0
        and num_nonnulls(household_id, ${LIMIT}, ${LIMIT_LINKS}, scheduled_item_id) = 0
        and ${noInvitation}${noLoan}
      when 'invited' then num_nulls(${INVITATION}, invitation_id) = 0
        and household_id is null and ${has('person_email')} and ${noOther}
      when 'invite_accepted' then num_nulls(household_id, ${INVITATION}) = 0
        and ${has('person_email')} and ${has('invitation_id')} and ${noOther}
      when 'invite_declined' then num_nulls(household_id, ${INVITATION}) = 0
        and ${has('person_email')} and ${has('invitation_id')} and ${noOther}
      ${loans ? loanCases.join('\n      ') : ''}
    end, false)
  )`
}

/** A loan was shared with someone, or a repayment of one was recorded */
export default class extends BaseSchema {
  protected tableName = 'notifications'

  async up() {
    this.schema.raw('alter table notifications drop constraint notifications_shape_check')
    this.schema.alterTable(this.tableName, (table) => {
      // Deleted with the loan, not cleared as other links are. Without the loan
      // nothing could tell who sees it, and the alert would come back to people who
      // had lost sight of it.
      table.integer('loan_id').nullable().index()
      // With the household, as the other links
      table
        .foreign(['loan_id', 'household_id'], 'notifications_loan_id_foreign')
        .references(['id', 'household_id'])
        .inTable('loans')
        .onDelete('CASCADE')
      // Paisa: what was still owed when the alert was made
      table.bigInteger('outstanding').nullable()
    })
    this.schema.raw(shape(true))
  }

  /** The new kinds do not fit the old table, so they are removed */
  async down() {
    const kinds = LOAN_KINDS.map((kind) => `'${kind}'`).join(', ')
    this.schema.raw(`delete from notifications where kind in (${kinds})`)
    this.schema.raw('alter table notifications drop constraint notifications_shape_check')
    // Its index and key go with the column
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumns('loan_id', 'outstanding')
    })
    this.schema.raw(shape(false))
  }
}
