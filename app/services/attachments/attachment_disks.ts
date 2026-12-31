import app from '@adonisjs/core/services/app'
import env from '#start/env'
import { FSDriver } from '@adonisjs/drive/drivers/fs'
import { mkdir, opendir, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { WriteOptions } from '@adonisjs/drive/types'

/**
 * Where attached files can be kept, for "config/drive.ts": a folder of this
 * machine here, and an S3 store in "s3_driver.ts". Only "attachment_store_service.ts" uses
 * them.
 */

/**
 * How long a store may take, in milliseconds. A save with a store that hangs ends
 * after "answer" if it hung before, and after about "uploads" and "answer" more if it
 * stops half way. That is less than the 60 seconds many proxies wait.
 */
export const STORE_LIMITS = {
  /** For anything but an upload: a question, a removal, or the start of a file */
  answer: 6000,
  /** For one upload, whatever its size, and for each MB more: 30 seconds for 10 MB */
  upload: 10_000,
  uploadPerMB: 2000,
  /** For all uploads of a request, 100 MB at most, so 2.3 MB a second are enough */
  uploads: 45_000,
  /** Between two pieces of a file that is being read, however slow its reader is */
  stall: 15_000,
}

/** What both drivers can also do, for the files that no row knows */
export type Listing = {
  /** Where the files are, for the person who runs a command. Never a key */
  describe(): string
  /** Everything at the top level, at most "size" at a time, without Drive's own listing */
  pages(size: number): AsyncGenerator<StoredPage>
}

export type StoredFile = { name: string; size: number; modifiedAt: Date }

/** "folders" counts whatever is no file. Drive's listing throws at names it does not like */
export type StoredPage = { files: StoredFile[]; folders: number }

/** An absolute path is used as it is, any other is under the app root */
export function attachmentsPath() {
  return resolve(app.makePath(), env.get('ATTACHMENTS_PATH') || 'storage/attachments')
}

/** A folder that only the app's own user can read, where no file replaces another */
export class PrivateFolderDriver extends FSDriver implements Listing {
  constructor(private folder: string) {
    super({ location: folder, visibility: 'private' })
  }

  async put(key: string, contents: string | Uint8Array, options?: WriteOptions) {
    await mkdir(this.folder, { recursive: true, mode: 0o700 })
    await writeFile(join(this.folder, key), contents, {
      flag: 'wx',
      mode: 0o600,
      signal: options?.signal,
    })
  }

  describe() {
    return `the folder ${this.folder}`
  }

  /** A folder that is not there yet has no files. Any other failure is thrown */
  async *pages(size: number) {
    const folder = await opendir(this.folder).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!folder) return

    let page: StoredPage = { files: [], folders: 0 }
    for await (const entry of folder) {
      if (!entry.isFile()) {
        page.folders++
      } else {
        // Removed since it was listed
        const found = await stat(join(this.folder, entry.name)).catch((error) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (found) page.files.push({ name: entry.name, size: found.size, modifiedAt: found.mtime })
      }
      if (page.files.length + page.folders >= size) {
        yield page
        page = { files: [], folders: 0 }
      }
    }
    yield page
  }
}
