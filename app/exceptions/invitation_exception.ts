import BusinessRuleException from '#exceptions/business_rule_exception'

/** "form" means the invitation itself, which the form shows above its fields */
export type InvitationField = 'email' | 'form'

export default class InvitationException extends BusinessRuleException<InvitationField> {}
