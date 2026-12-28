import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import Attachment from '#models/attachment'
import Household from '#models/household'
import {
  accessTo,
  accountInCharge,
  onlyVisibleEntries,
  onlyVisibleLoans,
} from '#services/account_access'
import { parseFileSize } from '#services/file_size'
import { detectType } from '#services/file_type'
import {
  attachmentMessages,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_SIZE,
  MAX_HOUSEHOLD_STORAGE,
} from '#services/attachment_rules'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type Transaction from '#models/transaction'
import type { HouseholdRef, Member } from '#services/households'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'

/**
 * The only place that stores, reads and removes attached files. It knows
 * nothing about the kind of entry, so anything that writes a "transactions" row
 * can use it. It does know that an entry belongs to a household and who can see it,
 * and to a member the files of any other entry do not exist.
 *
 * A file is written before its row is committed and removed after its row is
 * gone, so a row never points at nothing.
 */

/** A file as it arrived, not yet checked */
export type Upload = {
  /** Where its content is for now. Null if it was too big or too many to keep */
  tmpPath: string | null
  /** As the browser sent it */
  name: string
  /** Bytes */
  size: number
}

export type AttachmentChanges = { add: Upload[]; removeIds: number[] }

/** Thrown for a file that cannot be attached. The message can be shown. */
export class AttachmentError extends Error {
  name = 'AttachmentError'
  readonly field = 'attachments'
}

type EntryRow = Pick<Transaction, 'id' | 'householdId' | 'fromAccountId' | 'toAccountId'>

const MAX_NAME = 200
const MAX_ID = 2_147_483_647

/** For the files of all households, unless "ATTACHMENTS_TOTAL_LIMIT" says otherwise */
const DEFAULT_TOTAL_LIMIT = '20gb'
const STORAGE_LOCK = 'attachment_storage'

/** An absolute path is used as it is, any other is under the app root */
export function attachmentsPath() {
  return resolve(app.makePath(), env.get('ATTACHMENTS_PATH') || 'storage/attachments')
}

/** Stored names are random, and "basename" keeps them inside the folder */
const filePath = (storagePath: string) => join(attachmentsPath(), basename(storagePath))

/**
 * The name to show and to download as: without folders or control characters,
 * including those that reverse the direction of text, and not too long
 */
export function cleanName(name: string) {
  const base = name.toWellFormed().split(/[/\\]/).pop()!
  const clean = base.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim()
  if (!clean || clean === '.' || clean === '..') return 'file'

  const characters = [...clean]
  if (characters.length <= MAX_NAME) return clean

  const extension = [...(clean.match(/\.[^.]{1,10}$/)?.[0] ?? '')]
  return [...characters.slice(0, MAX_NAME - extension.length), ...extension].join('')
}

/** Checks every file before any is stored */
async function check(uploads: Upload[]) {
  if (uploads.length > MAX_ATTACHMENTS) {
    const extra = cleanName(uploads[MAX_ATTACHMENTS].name)
    throw new AttachmentError(attachmentMessages.tooMany(extra))
  }

  const files = []
  for (const { tmpPath, size, name: given } of uploads) {
    const name = cleanName(given)
    if (size === 0) throw new AttachmentError(attachmentMessages.empty(name))
    if (size > MAX_ATTACHMENT_SIZE || !tmpPath) {
      throw new AttachmentError(attachmentMessages.tooLarge(name))
    }

    const type = detectType(await readFile(tmpPath))
    if (!type) throw new AttachmentError(attachmentMessages.wrongType(name))

    files.push({ tmpPath, name, size, type, storagePath: randomUUID() })
  }

  return files
}

/**
 * Writes an entry and changes its attachments, in one database transaction.
 *
 * "write" creates or changes the entry with the client it is given. It has to
 * leave the entry's row locked (the ledger does), so that two changes at once
 * cannot go over the limit together, and its accounts, so that access cannot be
 * taken away meanwhile. Changing files needs the same right as changing the entry.
 */
export async function saveWithAttachments<T extends EntryRow>(
  write: (client: TransactionClientContract) => Promise<T>,
  { add, removeIds }: AttachmentChanges,
  member: Member
): Promise<T> {
  const files = await check(add)
  const written: string[] = []
  let removed: string[] = []
  let entry: T

  try {
    if (files.length) await mkdir(attachmentsPath(), { recursive: true, mode: 0o700 })
    for (const file of files) {
      written.push(file.storagePath)
      await writeFile(filePath(file.storagePath), await readFile(file.tmpPath), {
        flag: 'wx',
        mode: 0o600,
      })
    }

    entry = await db.transaction(async (client) => {
      const saved = await write(client)
      if (saved.householdId !== member.householdId) {
        throw new AttachmentError('This entry does not exist')
      }
      if (files.length || removeIds.length) await checkCanAttach(saved, member, client)
      removed = await removeRows(saved, removeIds, member, client)

      if (files.length) {
        const [{ count }] = await client
          .from('attachments')
          .where('transaction_id', saved.id)
          .count('* as count')
        const room = MAX_ATTACHMENTS - count
        if (files.length > room) {
          throw new AttachmentError(attachmentMessages.tooMany(files[Math.max(0, room)].name))
        }

        await Attachment.createMany(
          files.map((file) => ({
            transactionId: saved.id,
            originalName: file.name,
            mimeType: file.type,
            size: file.size,
            storagePath: file.storagePath,
            uploadedBy: member.id,
          })),
          { client }
        )
        await checkStorage(member, client)
      }

      return saved
    })
  } catch (error) {
    await removeFiles(written)
    throw error
  }

  await removeFiles(removed)
  return entry
}

/** Bytes of all files, or of those of one household */
async function storedBytes(
  client: TransactionClientContract | typeof db,
  household?: HouseholdRef
) {
  const query = client.from('attachments')
  if (household) {
    query
      .join('transactions', 'transactions.id', 'attachments.transaction_id')
      .where('transactions.household_id', household.householdId)
  }
  const [{ bytes }] = await query.sum('attachments.size as bytes')
  return Number(bytes ?? 0)
}

/**
 * Refuses files that take the household or the whole app over its limit. Call it
 * once their rows are there and the removed ones are gone, as the last thing in the
 * transaction: whoever has one of these locks then waits for nothing but the second,
 * so they cannot deadlock. They are advisory locks, so that inserts that only refer
 * to the household do not wait for them.
 */
async function checkStorage(household: HouseholdRef, client: TransactionClientContract) {
  // Whoever waited adds up in a new query, which sees what the other one committed
  await client.rawQuery('select pg_advisory_xact_lock(hashtext(?), ?)', [
    STORAGE_LOCK,
    household.householdId,
  ])
  if ((await storedBytes(client, household)) > MAX_HOUSEHOLD_STORAGE) {
    throw new AttachmentError(attachmentMessages.householdFull)
  }

  await client.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [STORAGE_LOCK])
  // "start/env.ts" has checked that it can be read
  const limit = parseFileSize(env.get('ATTACHMENTS_TOTAL_LIMIT', DEFAULT_TOTAL_LIMIT))!
  if ((await storedBytes(client)) > limit) {
    logger.warn('Refused files, as ATTACHMENTS_TOTAL_LIMIT is reached')
    throw new AttachmentError(attachmentMessages.appFull)
  }
}

/**
 * How full the household's storage is, in percent, for its owner. Null for anyone
 * else. It counts files on entries that the owner may not see either, so it is
 * rounded to tens here, and the figure behind it must not leave the server.
 */
export async function storageShare({ id, householdId }: Member): Promise<number | null> {
  const own = await Household.query().where({ id: householdId, ownerId: id }).first()
  if (!own) return null

  const share = (await storedBytes(db, { householdId })) / MAX_HOUSEHOLD_STORAGE
  return Math.min(100, Math.round(share * 10) * 10)
}

/** The ledger checks this too, but "write" need not be the ledger's */
async function checkCanAttach(entry: EntryRow, member: Member, client: TransactionClientContract) {
  const id = accountInCharge(entry)
  const access = await accessTo(member, [id], client)
  if (id === null || !access.get(id)?.spend) {
    throw new AttachmentError('You cannot change the files of this entry')
  }
}

/**
 * Deletes the rows of an entry's own attachments, and says which files they
 * had. One that is already gone is passed over, and so is one that the member cannot
 * see, which must look the same. The entry itself can be hidden from them by now, if
 * they have just moved it to an account that they cannot view.
 */
async function removeRows(
  { id: entryId }: { id: number },
  ids: number[],
  member: Member,
  client: TransactionClientContract
) {
  const safeIds = ids.filter((id) => Number.isInteger(id) && id > 0 && id <= MAX_ID)
  if (safeIds.length === 0) return []

  const rows = await Attachment.query({ client })
    .whereIn('id', safeIds)
    .where((either) =>
      either.where('transactionId', entryId).orWhere((other) => onlyVisibleFiles(other, member))
    )
  if (rows.some((row) => row.transactionId !== entryId)) {
    throw new AttachmentError('That file is not attached to this entry')
  }
  await Attachment.query({ client })
    .whereIn(
      'id',
      rows.map((row) => row.id)
    )
    .delete()

  return rows.map((row) => row.storagePath)
}

/**
 * Removes stored files. Call it only once their rows are gone for good. A file
 * that cannot be removed is logged and left behind.
 */
export async function removeFiles(storagePaths: string[]) {
  for (const storagePath of storagePaths) {
    try {
      await unlink(filePath(storagePath))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      logger.error({ err: error, storagePath }, 'Could not remove an attached file')
    }
  }
}

/**
 * Keeps the files of entries that the member can see. A loan that they can see comes
 * with all its entries, so with the files of those too.
 */
function onlyVisibleFiles(query: ModelQueryBuilderContract<typeof Attachment>, member: Member) {
  return query.where((either) =>
    either
      .whereHas('transaction', (entry) => onlyVisibleEntries(entry, member))
      .orWhereHas('transaction', (entry) =>
        entry.whereHas('loan', (loan) => onlyVisibleLoans(loan, member))
      )
  )
}

/**
 * An attachment with its content, or null if the household has no such attachment
 * that the member can see, or its file is missing
 */
export async function openAttachment(member: Member, id: number) {
  if (!Number.isInteger(id) || id <= 0 || id > MAX_ID) return null

  const attachment = await onlyVisibleFiles(Attachment.query().where('id', id), member).first()
  if (!attachment) return null

  try {
    const handle = await open(filePath(attachment.storagePath))
    const { size } = await handle.stat()
    return { attachment, size, stream: handle.createReadStream() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    logger.warn({ attachmentId: id }, 'The file of an attachment is missing')
    return null
  }
}
