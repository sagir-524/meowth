import { BaseCommand } from '@adonisjs/core/ace'
import { openGaps } from '#services/system/legal'

export default class LegalGaps extends BaseCommand {
  static commandName = 'legal:gaps'
  static description = 'List what the terms and privacy pages still need from the operator'

  async run() {
    const gaps = openGaps()
    if (gaps.length === 0) {
      this.logger.success('Nothing is left to fill in')
      return
    }

    this.logger.log(`Still to be filled in, in app/services/system/legal.ts (${gaps.length}):`)
    for (const { key, label } of gaps) this.logger.log(`  ${key}: ${label}`)
  }
}
