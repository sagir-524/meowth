import { LoanShareSchema } from '#database/schema'

/**
 * A loan that is shared with a member by name. Written only by
 * app/services/loan_sharing.ts. Who may see and manage a loan is decided in
 * app/services/account_access.ts.
 */
export default class LoanShare extends LoanShareSchema {}
