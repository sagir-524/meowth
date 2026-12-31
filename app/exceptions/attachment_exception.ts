import BusinessRuleException from '#exceptions/business_rule_exception'

/** Thrown for a file that cannot be attached. */
export default class AttachmentException extends BusinessRuleException<'attachments'> {
  constructor(message: string) {
    super('attachments', message)
  }
}
