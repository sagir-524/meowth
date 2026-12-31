import {
  attachmentMessages,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_SIZE,
} from '#services/attachments/attachment_rules'
import { cleanName, type Upload } from '#services/attachments/attachment_service'
import { countTowards, isTooMany, waitFor } from '#services/auth/rate_limit_service'
import { errors as vineErrors } from '@vinejs/vine'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    /** The files sent as "attachments", set by this middleware */
    uploads?: Upload[]
  }
}

/** Ten full files, and room for the rest of the form */
const TOTAL_LIMIT = '101mb'

/** Requests with files, for each person in all their households */
const UPLOADS_PER_HOUR = 60
const UPLOADS_PER_DAY = 300

/**
 * Reads a multipart body. The body parser leaves it unread (see
 * "config/bodyparser.ts"), so this must run after "auth": nothing is taken from
 * someone who is signed out. The temporary files are removed when the request
 * is done, however it ends.
 */
export default class EntryUploadsMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const { request } = ctx
    const multipart = request.multipart
    ctx.uploads = []
    if (!multipart || !request.is(['multipart/form-data'])) return next()

    // The app's forms are only multipart when they have files, so others do not count
    await countUpload(ctx.auth.getUserOrFail().id)

    const uploads: Upload[] = ctx.uploads
    let folder: Promise<string> | undefined

    multipart.onFile('*', { deferValidations: true }, async (part, report) => {
      try {
        const wanted = /^attachments(\[\d*\])?$/.test(part.name)
        const upload: Upload = { tmpPath: null, name: part.filename, size: 0 }
        const index = wanted ? uploads.push(upload) - 1 : -1
        // What is over a limit is read and dropped, so that it can be named
        const keep = wanted && index < MAX_ATTACHMENTS

        folder ??= mkdtemp(join(tmpdir(), `meowth-upload-${process.pid}-`))
        const path = join(await folder, String(index))
        const file = keep ? await open(path, 'wx', 0o600) : null
        if (file) upload.tmpPath = path

        try {
          for await (const chunk of part) {
            await report(chunk)
            upload.size += chunk.length
            if (upload.size <= MAX_ATTACHMENT_SIZE) await file?.write(chunk)
          }
        } finally {
          await file?.close()
        }
        return {}
      } catch (error) {
        // An unread part would hold up the rest of the body for ever
        part.resume()
        multipart.abort(error as Error)
      }
    })

    try {
      try {
        await multipart.process({ limit: TOTAL_LIMIT })
      } catch (error) {
        if ((error as { status?: number }).status !== 413) throw error
        throw tooLarge(uploads)
      }

      return await next()
    } finally {
      const made = await folder?.catch(() => null)
      if (made) await rm(made, { recursive: true, force: true })
    }
  }
}

/** On the attachments field, as the same form can still be saved without files */
async function countUpload(userId: number) {
  try {
    await countTowards([
      { key: `upload_hour:${userId}`, requests: UPLOADS_PER_HOUR, duration: '1 hour' },
      { key: `upload_day:${userId}`, requests: UPLOADS_PER_DAY, duration: '1 day' },
    ])
  } catch (error) {
    if (!isTooMany(error)) throw error
    throw refusal(attachmentMessages.tooOften(waitFor(error)))
  }
}

/** A message on the attachments field, instead of a "413" page */
function tooLarge(uploads: Upload[]) {
  const large = uploads.find((upload) => upload.size > MAX_ATTACHMENT_SIZE)
  const last = cleanName(uploads.at(-1)?.name ?? '')
  const message = large
    ? attachmentMessages.tooLarge(cleanName(large.name))
    : uploads.length > MAX_ATTACHMENTS
      ? attachmentMessages.tooMany(cleanName(uploads[MAX_ATTACHMENTS].name))
      : attachmentMessages.tooLargeTogether(last)

  return refusal(message)
}

function refusal(message: string) {
  return new vineErrors.E_VALIDATION_ERROR([{ field: 'attachments', message, rule: 'attachment' }])
}
