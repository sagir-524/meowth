import BusinessRuleException from '#exceptions/business_rule_exception'

export type LoanField =
  | 'loan'
  | 'repayment'
  | 'person'
  | 'direction'
  | 'amount'
  | 'date'
  | 'dueOn'
  | 'note'
  | 'accountId'
  | 'people'

/** "loan" and "repayment" mean the thing itself, and "people" those it is shared with. */
export default class LoanException extends BusinessRuleException<LoanField> {}
