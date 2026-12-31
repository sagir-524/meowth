import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/** Shown without "--names" */
const FIRST = 10

function sizeOf(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

const filesOf = (count: number) => (count === 1 ? '1 file' : `${count} files`)

export default class AttachmentsOrphans extends BaseCommand {
  static commandName = 'attachments:orphans'
  static description = 'Find attached files that the database does not know, and remove them'
  static options: CommandOptions = { startApp: true }

  @flags.boolean({
    flagName: 'delete',
    description: 'Remove them. Without it they are only listed',
  })
  declare remove: boolean

  @flags.boolean({
    description: 'With --delete: remove even if this looks like the wrong database or store',
  })
  declare force: boolean

  @flags.boolean({ description: 'Show every file name and attachment id, not only the first' })
  declare names: boolean

  /**
   * A person can be asked, even one who pipes the output elsewhere. A method, so that
   * tests can say there is one
   */
  hasTerminal() {
    return !!process.stdin.isTTY
  }

  async run() {
    // Imported here because services need the booted app
    const { default: env } = await import('#start/env')
    const { describeStore } = await import('#services/attachments/attachment_store_service')
    const { findOrphans, removeOrphans } =
      await import('#services/attachments/attachment_orphan_service')
    const { default: StoreUnavailableException } =
      await import('#exceptions/store_unavailable_exception')

    this.logger.info(
      `Database: ${env.get('DB_DATABASE')} at ${env.get('DB_HOST')}:${env.get('DB_PORT')}`
    )
    this.logger.info(`Store: ${await describeStore()}`)

    let report
    try {
      report = await findOrphans()
    } catch (error) {
      if (!(error instanceof StoreUnavailableException)) throw error
      this.#fail('The store is not available, or is not there. Nothing was removed')
      return
    }

    const { stored, orphans, young, foreign, missing, refusal } = report
    this.logger.info(
      `${filesOf(stored.count)} of attachments in the store, ${sizeOf(stored.bytes)}`
    )
    if (foreign) {
      this.logger.info(`Not from Meowth, and left alone: ${foreign} (files and folders)`)
    }
    if (young.count) {
      this.logger.info(
        `Not in the database but younger than a day, and left alone: ${filesOf(young.count)}, ${sizeOf(young.bytes)}`
      )
    }
    if (missing.length) {
      this.logger.warning(
        `Attachments whose file is missing: ${missing.length}. Ids: ${this.#some(missing)}`
      )
    }
    if (report.storeLooksWrong) {
      this.#fail(
        'The store has none of the files that the database knows. Is it the right one? Nothing was removed'
      )
      return
    }
    if (!orphans.length) {
      this.logger.success('No files to remove')
      return
    }

    const bytes = orphans.reduce((sum, file) => sum + file.size, 0)
    this.logger.info(
      `Not in the database and older than a day: ${filesOf(orphans.length)}, ${sizeOf(bytes)}`
    )
    this.logger.info(`Names: ${this.#some(orphans.map((file) => file.name))}`)

    if (!this.remove) {
      if (refusal) this.logger.warning(`${refusal}. --delete alone would remove nothing`)
      this.logger.info('Nothing was removed. Run it with --delete to remove them')
      return
    }
    if (refusal && !this.force) {
      this.#fail(`${refusal}. Nothing was removed. If both are right, add --force`)
      return
    }
    if (refusal) this.logger.warning(`${refusal}. Removing all the same, as --force was given`)
    if (
      this.hasTerminal() &&
      !(await this.prompt.confirm(`Remove ${filesOf(orphans.length)} for good?`))
    ) {
      this.logger.info('Nothing was removed')
      return
    }

    const { removed, kept, failed } = await removeOrphans(report, { force: this.force })
    this.logger.success(`Removed ${filesOf(removed.count)}, ${sizeOf(removed.bytes)}`)
    if (kept) this.logger.info(`Kept, as the database knows them now: ${filesOf(kept)}`)
    if (failed) this.#fail(`Could not remove ${filesOf(failed)}. See the log, and run it again`)
  }

  #fail(message: string) {
    this.logger.error(message)
    this.exitCode = 1
  }

  #some(items: (string | number)[]) {
    if (this.names || items.length <= FIRST) return items.join(', ')
    return `${items.slice(0, FIRST).join(', ')} and ${items.length - FIRST} more (--names shows all)`
  }
}
