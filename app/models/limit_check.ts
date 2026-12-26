import { LimitCheckSchema } from '#database/schema'

/** A changed expense whose limits must be checked. Written by app/services/limit_check_queue.ts. */
export default class LimitCheck extends LimitCheckSchema {}
