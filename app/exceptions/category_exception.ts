import BusinessRuleException from '#exceptions/business_rule_exception'

export type CategoryField = 'category' | 'name' | 'kind' | 'parentId'

/** "category" means the category itself, not one input. */
export default class CategoryException extends BusinessRuleException<CategoryField> {}
