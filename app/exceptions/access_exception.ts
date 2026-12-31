import BusinessRuleException from '#exceptions/business_rule_exception'

export type AccessField = 'account' | 'person'

export default class AccessException extends BusinessRuleException<AccessField> {}
