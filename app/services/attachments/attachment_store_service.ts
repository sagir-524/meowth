import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import { Disk } from '@adonisjs/drive'
import { STORE_LIMITS, type Listing } from '#services/attachments/attachment_disks'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { Readable } from 'node:stream'
import StoreUnavailableException from '#exceptions/store_unavailable_exception'

/**
 * Puts attached files in their store, a folder or an S3 bucket, and gets and removes
 * them, each within the time of STORE_LIMITS. Only "attachment_service.ts" uses this, as
 * nothing here asks for rights. Never call it inside a database transaction.
 *
 * A file is only "missing" when the store says so. Anything else that goes wrong is
 * a StoreUnavailableException, logged here.
 */

/** A checked file that is still in the folder of its request */
type NewFile = { tmpPath: string; storagePath: string; size: number }

/** At once for each request. Each has its whole file in memory */
const UPLOADS_AT_ONCE = 3
const REMOVALS_AT_ONCE = 5

const MB = 1024 * 1024

const storeDisk = () => app.container.make(Disk)

/** Both drivers of "config/drive.ts" can list */
async function listing() {
  const disk = await storeDisk()
  return disk.driver as unknown as Listing
}

/** Stored names are random, and "basename" keeps them inside the folder or bucket */
const keyOf = (storagePath: string) => basename(storagePath)

type StoreError = Error & {
  code?: string
  /** Set by the S3 client, without a status if nothing was answered */
  $metadata?: { httpStatusCode?: number; attempts?: number }
}

/** What went wrong below Drive, whose own errors only say which file it was */
function reasonOf(error: unknown): StoreError {
  const { cause } = error as Error
  return (cause instanceof Error ? cause : error) as StoreError
}

/**
 * For the log. Never the error itself: the message, headers and response that the S3
 * client keeps in it can hold the access key and a signature.
 */
function visible(error: unknown) {
  const { name, code, $metadata } = reasonOf(error)
  return { name, code, status: $metadata?.httpStatusCode, attempts: $metadata?.attempts }
}

/** Not that the bucket is missing, which would make every file look lost */
function isMissing(error: unknown) {
  const { name, code } = reasonOf(error)
  return code === 'ENOENT' || name === 'NoSuchKey' || name === 'NotFound'
}

/** An S3 store that did not even answer. The next request would wait in vain as well */
function gotNoAnswer(error: unknown) {
  const { name, $metadata } = reasonOf(error)
  return name === 'AbortError' || (!!$metadata && !$metadata.httpStatusCode)
}

/** Works on some at a time. "work" says whether to go on with more */
async function eachOf<T>(items: T[], atOnce: number, work: (item: T) => Promise<boolean>) {
  const waiting = [...items]
  let goesOn = true
  const worker = async () => {
    while (goesOn && waiting.length) {
      const more = await work(waiting.shift()!)
      if (!more) goesOn = false
    }
  }
  await Promise.all(Array.from({ length: atOnce }, worker))

  return waiting
}

/**
 * Stores all files, or none: if one fails, those that were stored are removed again.
 * One that got no answer in time may still arrive after that. It is logged by its
 * name, and has no row.
 */
export async function storeFiles(files: NewFile[]) {
  if (!files.length) return

  const disk = await storeDisk()
  // Finds a store that is down or hangs in little time, and before anything is sent
  await disk.exists(keyOf(files[0].storagePath)).catch((error) => {
    logger.error({ error: visible(error) }, 'The store of attached files is not available')
    throw new StoreUnavailableException()
  })

  const all = AbortSignal.timeout(STORE_LIMITS.uploads)
  const started: string[] = []
  let failure: unknown
  await eachOf(files, UPLOADS_AT_ONCE, async ({ tmpPath, storagePath, size }) => {
    try {
      const content = await readFile(tmpPath)
      started.push(storagePath)
      const { upload, uploadPerMB } = STORE_LIMITS
      const own = AbortSignal.timeout(upload + Math.ceil((uploadPerMB * size) / MB))
      await disk
        .put(keyOf(storagePath), content, { signal: AbortSignal.any([all, own]) })
        .catch((error) => {
          logger.error(
            { storagePath, error: visible(error) },
            gotNoAnswer(error)
              ? 'Gave up storing an attached file, which may still arrive'
              : 'Could not store an attached file'
          )
          throw new StoreUnavailableException()
        })
      return true
    } catch (error) {
      failure ??= error
      return false
    }
  })

  if (failure) {
    await removeFiles(started)
    throw failure
  }
}

/**
 * Removes stored files. Call it only once their rows are gone for good. It never
 * throws: a file that cannot be removed is logged, left behind and returned.
 */
export async function removeFiles(storagePaths: string[]) {
  if (!storagePaths.length) return []

  const disk = await storeDisk()
  const failed: string[] = []
  const left = await eachOf(storagePaths, REMOVALS_AT_ONCE, async (storagePath) => {
    try {
      await disk.delete(keyOf(storagePath))
      return true
    } catch (error) {
      logger.error({ storagePath, error: visible(error) }, 'Could not remove an attached file')
      failed.push(storagePath)
      return !gotNoAnswer(error)
    }
  })
  if (left.length) {
    logger.error(
      { storagePaths: left },
      'Left attached files behind, as their store does not answer'
    )
  }
  return [...failed, ...left]
}

/** Where the files are, without a key */
export async function describeStore() {
  const store = await listing()
  return store.describe()
}

/**
 * What is in the store, a page at a time. A list that cannot be read to its end is a
 * StoreUnavailableException, never a shorter list.
 */
export async function* listFiles(pageSize: number) {
  const store = await listing()
  try {
    yield* store.pages(pageSize)
  } catch (error) {
    logger.error({ error: visible(error) }, 'Could not list the attached files')
    throw new StoreUnavailableException()
  }
}

/** A stored file with its size in bytes, or null if it is missing */
export async function openFile(storagePath: string) {
  const disk = await storeDisk()
  const key = keyOf(storagePath)

  try {
    const { contentLength: size } = await disk.getMetaData(key).catch(async (error) => {
      // Said of a missing bucket too. Only reading tells the two apart
      if (reasonOf(error).name !== 'NotFound') throw error
      const found = await disk.getStream(key)
      found.destroy()
      throw error
    })
    return { size, stream: await steady(await disk.getStream(key), storagePath) }
  } catch (error) {
    if (isMissing(error)) return null
    logger.error({ storagePath, error: visible(error) }, 'Could not open an attached file')
    throw new StoreUnavailableException()
  }
}

/**
 * The same content, once its first piece is there. A store that stops half way ends
 * it with an error, but a reader may take its time. A reader that goes away closes
 * the source at once.
 */
async function steady(source: Readable, storagePath: string) {
  const pieces = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  const next = async (limit: number) => {
    const timer = setTimeout(
      () => source.destroy(Object.assign(new Error('Stalled'), { code: 'E_STALLED' })),
      limit
    )
    try {
      return await pieces.next()
    } finally {
      clearTimeout(timer)
    }
  }

  // Before the headers of the answer are sent, so that it can still be an error
  let first: IteratorResult<Buffer> | null = await next(STORE_LIMITS.answer)

  return new Readable({
    async read() {
      try {
        const { done, value } = first ?? (await next(STORE_LIMITS.stall))
        first = null
        this.push(done ? null : value)
      } catch (error) {
        if (this.destroyed) return
        logger.error({ storagePath, error: visible(error) }, 'An attached file ended half way')
        this.destroy(error as Error)
      }
    },
    destroy(error, done) {
      source.destroy()
      done(error)
    },
  })
}
