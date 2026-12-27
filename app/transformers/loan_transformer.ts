import type { LoanSummary } from '#services/loans'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** A loan with what has been repaid and what is outstanding */
export default class LoanTransformer extends BaseTransformer<LoanSummary> {
  toObject() {
    const { loan, repaid, outstanding, settled } = this.resource
    const { id, person, direction, amount, date, dueOn, note, predatesApp } = loan

    return {
      id,
      person,
      direction,
      amount,
      date,
      dueOn,
      note,
      predatesApp,
      repaid,
      outstanding,
      settled,
    }
  }
}
