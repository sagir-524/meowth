import BusinessRuleException from '#exceptions/business_rule_exception'

export type AccountField = 'account' | 'name'

/** "account" means the account itself, not one input. */
export default class AccountException extends BusinessRuleException<AccountField> {}
