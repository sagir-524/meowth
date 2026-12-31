import { Job } from '@adonisjs/queue'
import logger from '@adonisjs/core/services/logger'
import { runLimitCheck } from '#services/planning/limit_check_service'

/** Checks the limits of one changed expense, by the id of its "limit_checks" row */
export default class CheckLimits extends Job<{ id: number }> {
  async execute() {
    await runLimitCheck(this.payload.id)
  }

  /** After the last retry */
  async failed(error: Error) {
    logger.error(
      { err: error, limitCheckId: this.payload.id },
      'Could not check limits. The next sweep tries again'
    )
  }
}
