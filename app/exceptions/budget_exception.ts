import BusinessRuleException from '#exceptions/business_rule_exception'

export type BudgetField = 'categoryId' | 'month' | 'amount'

export default class BudgetException extends BusinessRuleException<BudgetField> {}
