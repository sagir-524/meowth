import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import Attachment from '#models/attachment'
import Household from '#models/household'
import { onlyVisibleEntries, onlyVisibleLoans, refusalToChange } from '#services/account_access'
import { openFile, removeFiles, storeFiles } from '#services/attachment_store'
import { StoreUnavailableException } from '#exceptions/store_unavailable_exception'
import { memberIds } from '#services/household_members'
import { parseFileSize } from '#services/file_size'
import { detectType } from '#services/file_type'
import {
  attachmentMessages,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_SIZE,
  MAX_HOUSEHOLD_STORAGE,
} from '#services/attachment_rules'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type Transaction from '#models/transaction'
import type { HouseholdRef, Member } from '#services/households'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'

export { attachmentsPath } from '#services/attachment_disks'
export { removeFiles }

/**
 * The only place that stores, reads and removes attached files, by way of
 * "attachment_store.ts". It knows nothing about the kind of entry, so anything that
 * writes a "transactions" row can use it. It does know that an entry belongs to a household and who can see it,
 * and to a member the files of any other entry do not exist.
 *
 * A file is stored before its row is written and removed after its row is gone, so a
 * row never points at nothing. The store can be slow, so no transaction is open then.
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
  await storeFiles(files).catch((error) => {
    if (!(error instanceof StoreUnavailableException)) throw error
    throw new AttachmentError(attachmentMessages.unavailable)
  })

  let removed: string[] = []
  let entry: T

  try {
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
    await removeFiles(files.map((file) => file.storagePath))
    throw error
  }

  await removeFiles(removed)
  return entry
}

/** All files of the app, or those that count towards the limit of a household */
async function storedBytes(
  client: TransactionClientContract | typeof db,
  household?: HouseholdRef
) {
  const query = household ? filesInHand(household, client) : client.from('attachments')
  const [{ bytes }] = await query.sum('attachments.size as bytes')
  return Number(bytes ?? 0)
}

/**
 * Files on entries with an account of a former member do not count: nobody in the
 * household can change these entries ("refusalToChange"), so nobody could make room.
 * They count again once that person is back.
 */
function filesInHand(household: HouseholdRef, client: TransactionClientContract | typeof db) {
  const files = filesOf(household, client)
  for (const owner of ['transactions.from_owner_id', 'transactions.to_owner_id']) {
    files.where((side) => side.whereNull(owner).orWhereIn(owner, memberIds(household)))
  }
  return files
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

/** How many files there are on the entries of a household that the member can see */
export async function countVisibleFiles(member: Member): Promise<number> {
  const files = await onlyVisibleEntries(filesOf(member, db), member).count('* as total')
  return files[0].total
}

/**
 * What to give to "removeFiles" once the household is deleted and that is committed.
 * Call it with its entries locked, so that none gets another file.
 */
export async function storagePathsOf(
  household: HouseholdRef,
  client: TransactionClientContract
): Promise<string[]> {
  const files = await filesOf(household, client).select('attachments.storage_path as path')
  return files.map(({ path }) => path)
}

/** The same for some entries, which have to be locked too */
export async function storagePathsOfEntries(
  entryIds: number[],
  client: TransactionClientContract
): Promise<string[]> {
  const files: { path: string }[] = await client
    .from('attachments')
    .whereIn('transaction_id', entryIds)
    .select('storage_path as path')
  return files.map(({ path }) => path)
}

function filesOf({ householdId }: HouseholdRef, client: TransactionClientContract | typeof db) {
  return client
    .from('attachments')
    .join('transactions', 'transactions.id', 'attachments.transaction_id')
    .where('transactions.household_id', householdId)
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
  if ((await refusalToChange(member, entry, client)) !== null) {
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
 * that the member can see, or its file is missing. Rights come first: only someone who
 * may open it learns that the store is not available, by a StoreUnavailableException.
 */
export async function openAttachment(member: Member, id: number) {
  if (!Number.isInteger(id) || id <= 0 || id > MAX_ID) return null

  const attachment = await onlyVisibleFiles(Attachment.query().where('id', id), member).first()
  if (!attachment) return null

  const file = await openFile(attachment.storagePath)
  if (!file) {
    logger.warn({ attachmentId: id }, 'The file of an attachment is missing')
    return null
  }
  return { attachment, ...file }
}
