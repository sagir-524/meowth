import type { LoanSummary } from '#services/loans/loan_query_service'
import { isFormer } from '#services/households/household_member_service'
import type { Member } from '#services/households/member'
import { BaseTransformer } from '@adonisjs/core/transformers'

/**
 * A loan with what has been repaid and what is outstanding, as "member" sees it. Everyone
 * who sees a loan gets the same, so nothing here says whether it is shared: only those who
 * can manage it may know that ("sharingOf").
 */
export default class LoanTransformer extends BaseTransformer<LoanSummary> {
  constructor(
    summary: LoanSummary,
    protected member: Member
  ) {
    super(summary)
  }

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
      createdBy: loan.creator.displayName,
      /** Whether that person has left the household */
      createdByFormer: isFormer(loan.creator),
      /** Whether that person is the member */
      own: loan.createdBy === this.member.id,
    }
  }
}
