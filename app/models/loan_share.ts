import { LoanShareSchema } from '#database/schema'

/**
 * A loan that is shared with a member by name. Written only by
 * app/services/loans/loan_sharing_service.ts. Who may see and manage a loan is decided in
 * app/services/access/account_access_service.ts.
 */
export default class LoanShare extends LoanShareSchema {}
