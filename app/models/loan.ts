import { LoanSchema } from '#database/schema'

/**
 * Money lent to or borrowed from "person". Written by app/services/loans.ts,
 * along with its entries ("transactions.loan_id").
 */
export default class Loan extends LoanSchema {}
