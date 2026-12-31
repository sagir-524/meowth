import BusinessRuleException from '#exceptions/business_rule_exception'

export type LedgerField =
  | 'entry'
  | 'type'
  | 'amount'
  | 'date'
  | 'fromAccountId'
  | 'toAccountId'
  | 'categoryId'
  | 'personalForId'
  | 'accountId'
  | 'countedAmount'

/** "entry" means the entry itself, not one input. */
export default class LedgerException extends BusinessRuleException<LedgerField> {}
