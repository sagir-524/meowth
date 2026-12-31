import { BaseSchema } from '@adonisjs/lucid/schema'

/** The name that replaces theirs, as in "app/services/workflows/login_deletion_service.ts" */
const GONE = "person_name = 'Deleted person'"

/** The columns of the kinds before, from "add_invitations_to_notifications" */
const LIMIT = 'category_name, expense_category_name, total, limit_amount, month, created_by'
const LIMIT_LINKS = 'limit_check_id, transaction_id, category_id'
const REMINDER = 'name, due_on, made_on'
const INVITATION = 'household_name, person_name'

/** "forgets" lets the copy of a person who was deleted be without the two columns */
const shape = (forgets: boolean) => {
  const has = (column: string) =>
    forgets ? `(${column} is not null or ${GONE})` : `${column} is not null`
  const noOther = `num_nonnulls(amount, ${LIMIT}, ${LIMIT_LINKS}, ${REMINDER},
    scheduled_item_id, account_id) = 0`
  const noInvitation = `num_nonnulls(${INVITATION}, invitation_id, person_email) = 0`

  return `alter table notifications add constraint notifications_shape_check check (
    coalesce(case kind
      when 'limit' then num_nulls(household_id, amount, ${LIMIT}) = 0
        and num_nonnulls(${REMINDER}, scheduled_item_id, account_id) = 0 and ${noInvitation}
      when 'cost_due' then num_nulls(household_id, amount, ${REMINDER}) = 0
        and num_nonnulls(${LIMIT}, ${LIMIT_LINKS}, account_id) = 0 and ${noInvitation}
      when 'card_due' then num_nulls(amount, ${REMINDER}) = 0
        and num_nonnulls(household_id, ${LIMIT}, ${LIMIT_LINKS}, scheduled_item_id) = 0
        and ${noInvitation}
      when 'invited' then num_nulls(${INVITATION}, invitation_id) = 0
        and household_id is null and ${has('person_email')} and ${noOther}
      when 'invite_accepted' then num_nulls(household_id, ${INVITATION}) = 0
        and ${has('person_email')} and ${has('invitation_id')} and ${noOther}
      when 'invite_declined' then num_nulls(household_id, ${INVITATION}) = 0
        and ${has('person_email')} and ${has('invitation_id')} and ${noOther}
    end, false)
  )`
}

/**
 * Notifications about invitations have a copy of the name and address of the other
 * person. When that person deletes their login, the copy loses both. An
 * invitation that they answered can be deleted then. The notification stays.
 */
export default class extends BaseSchema {
  protected tableName = 'notifications'

  async up() {
    this.schema.raw('alter table notifications drop constraint notifications_shape_check')
    this.schema.raw(shape(true))
    this.schema.raw(
      `create index notifications_person_email_index on notifications (person_email)
        where person_email is not null`
    )
  }

  /** What was forgotten cannot come back, so those without an invitation are removed */
  async down() {
    this.schema.raw('drop index notifications_person_email_index')
    this.schema.raw(
      `delete from notifications
        where kind in ('invite_accepted', 'invite_declined') and invitation_id is null`
    )
    this.schema.raw(
      `update notifications set person_email = 'deleted@deleted.invalid'
        where person_name is not null and person_email is null`
    )
    this.schema.raw('alter table notifications drop constraint notifications_shape_check')
    this.schema.raw(shape(false))
  }
}
