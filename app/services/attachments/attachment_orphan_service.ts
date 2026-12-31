import db from '@adonisjs/lucid/services/db'
import { listFiles, removeFiles } from '#services/attachments/attachment_store_service'

/**
 * Stored files that no row in "attachments" knows, and rows whose file is missing,
 * for "node ace attachments:orphans". It only ever removes files, and only those of
 * the first kind.
 *
 * The danger is removing files that are needed. So a file is left alone unless it has
 * a name the app gives, is older than a day, and has no row, asked again right before
 * it is removed. And nothing is removed if the database looks like the wrong one for
 * this store, unless that is forced.
 */

export const ORPHAN_RULES = {
  /**
   * A younger file may be one whose entry is being saved: its row is there within
   * a minute (STORE_LIMITS). The store's clock dates the file and this machine's
   * clock is compared with it, so they would have to differ by nearly a day to matter.
   */
  olderThan: 24 * 60 * 60 * 1000,
  /** Removing this many is never too many */
  handful: 10,
  /** Else at most this share of the files that are old enough */
  share: 0.5,
  /** Files that are listed, or rows that are read, at once */
  page: 1000,
  /** Files that are removed after each question to the database */
  batch: 100,
}

/** As "randomUUID" makes them. Nothing else was stored by the app */
const STORED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

type Files = { count: number; bytes: number }

export type OrphanReport = {
  /** Every file with a name of the app */
  stored: Files
  /** Without a row and old enough, which are the ones that can be removed */
  orphans: { name: string; size: number }[]
  /** Without a row yet */
  young: Files
  /** Files and folders that the app did not put there */
  foreign: number
  /** Ids of attachments whose file is not in the store */
  missing: number[]
  /** The store shows none of the files that the database knows: it may be another one */
  storeLooksWrong: boolean
  /** Why nothing is removed unless that is forced */
  refusal: string | null
}

export class RefusedError extends Error {
  name = 'RefusedError'
}

async function rowsOf(names: string[]) {
  if (!names.length) return new Set<string>()

  const rows = await db.from('attachments').whereIn('storage_path', names).select('storage_path')
  return new Set<string>(rows.map((row) => row.storage_path))
}

/**
 * The store is listed before the database is asked about each page, so that a file
 * whose row is committed in between is not taken for one without.
 */
export async function findOrphans(): Promise<OrphanReport> {
  // Rows up to here had their file stored before the list is read
  const [{ last }] = await db.from('attachments').max('id as last')

  const listed = new Set<string>()
  const stored = { count: 0, bytes: 0 }
  const young = { count: 0, bytes: 0 }
  const orphans: OrphanReport['orphans'] = []
  let foreign = 0
  let known = 0
  let oldKnown = 0

  for await (const page of listFiles(ORPHAN_RULES.page)) {
    const files = page.files.filter((file) => STORED_NAME.test(file.name))
    foreign += page.folders + page.files.length - files.length

    const rows = await rowsOf(files.map((file) => file.name))
    const before = Date.now() - ORPHAN_RULES.olderThan
    for (const { name, size, modifiedAt } of files) {
      listed.add(name)
      stored.count++
      stored.bytes += size
      // A date that cannot be read is not old
      const old = modifiedAt.getTime() < before
      if (rows.has(name)) {
        known++
        if (old) oldKnown++
      } else if (old) {
        orphans.push({ name, size })
      } else {
        young.count++
        young.bytes += size
      }
    }
  }

  const missing: number[] = []
  let after = 0
  while (last !== null) {
    const rows = await db
      .from('attachments')
      .where('id', '>', after)
      .where('id', '<=', last)
      .orderBy('id')
      .limit(ORPHAN_RULES.page)
      .select('id', 'storage_path')
    if (!rows.length) break
    missing.push(...rows.filter((row) => !listed.has(row.storage_path)).map((row) => row.id))
    after = rows.at(-1).id
  }

  const [{ total }] = await db.from('attachments').count('* as total')
  return {
    stored,
    orphans,
    young,
    foreign,
    missing,
    storeLooksWrong: listed.size === 0 && missing.length > 0,
    refusal: refusalFor(Number(total), known, orphans.length, oldKnown),
  }
}

function refusalFor(rows: number, known: number, orphans: number, oldKnown: number) {
  const { handful, share } = ORPHAN_RULES
  if (!orphans) return null

  let reason: string
  if (!rows) {
    reason = 'The database has no attachments at all'
  } else if (!known) {
    reason = 'The database knows none of the files in this store'
  } else if (orphans > handful && orphans > share * (orphans + oldKnown)) {
    reason = `${orphans} of the ${orphans + oldKnown} files older than a day would be removed`
  } else {
    return null
  }
  return `${reason}. This looks like the wrong database or the wrong store`
}

/**
 * Removes the orphans of a report. "kept" got a row since, and "failed" could not be
 * removed, which includes those not tried once the store stopped removing.
 */
export async function removeOrphans({ orphans, refusal }: OrphanReport, { force = false } = {}) {
  if (refusal && !force) throw new RefusedError(refusal)

  const removed = { count: 0, bytes: 0 }
  let kept = 0
  let failed = 0
  for (let start = 0; start < orphans.length; start += ORPHAN_RULES.batch) {
    const batch = orphans.slice(start, start + ORPHAN_RULES.batch)
    // Asked again here: the report may be old, as a person was asked in between
    const rows = await rowsOf(batch.map((file) => file.name))
    const gone = batch.filter((file) => !rows.has(file.name))
    const left = new Set(await removeFiles(gone.map((file) => file.name)))

    kept += batch.length - gone.length
    failed += left.size
    for (const { name, size } of gone) {
      if (left.has(name)) continue
      removed.count++
      removed.bytes += size
    }
    if (left.size && left.size === gone.length) {
      failed += orphans.length - start - batch.length
      break
    }
  }

  return { removed, kept, failed }
}
