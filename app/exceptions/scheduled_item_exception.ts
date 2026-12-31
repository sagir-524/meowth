import BusinessRuleException from '#exceptions/business_rule_exception'

export type ScheduledItemField =
  | 'item'
  | 'name'
  | 'amount'
  | 'categoryId'
  | 'personalForId'
  | 'accountId'
  | 'frequency'
  | 'nextDueOn'
  | 'dueOn'
  | 'date'
  | 'fromAccountId'

/** "item" means the scheduled cost itself, and "dueOn", "date" and "fromAccountId" are fields of a payment. */
export default class ScheduledItemException extends BusinessRuleException<ScheduledItemField> {}
