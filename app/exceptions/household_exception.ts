import BusinessRuleException from '#exceptions/business_rule_exception'

/** "name" is the one typed to delete it. "household" means the household itself. */
export type HouseholdField = 'household' | 'name'

export default class HouseholdException extends BusinessRuleException<HouseholdField> {}
