import BusinessRuleException from '#exceptions/business_rule_exception'

/** Thrown for a password that does not let them. */
export default class PasswordException extends BusinessRuleException<'password'> {
  constructor(message: string) {
    super('password', message)
  }
}
