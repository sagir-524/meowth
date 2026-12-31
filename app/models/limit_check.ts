import { LimitCheckSchema } from '#database/schema'

/** A changed expense whose limits must be checked. Written by app/services/ledger/limit_check_queue_service.ts. */
export default class LimitCheck extends LimitCheckSchema {}
