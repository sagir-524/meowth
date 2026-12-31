import { openAttachment } from '#services/attachments/attachment_service'
import { errors } from '@adonisjs/lucid'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Nothing an attached file holds may run or load anything, and "sandbox" takes
 * away its origin. Images and PDFs are still displayed.
 */
const POLICY =
  "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"

/** A header can only hold ASCII, so the real name is sent percent-encoded too */
export function contentDisposition(kind: 'inline' | 'attachment', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\;%]/g, '_')
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  )

  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

export default class AttachmentsController {
  async show(ctx: HttpContext) {
    const { params, response } = ctx
    const found = await openAttachment(memberOf(ctx), Number(params.id))
    if (!found) throw new errors.E_ROW_NOT_FOUND()

    const { attachment, size, stream } = found
    const type = attachment.mimeType
    const inline = type === 'application/pdf' || type.startsWith('image/')

    response.header('Content-Type', type)
    response.header('Content-Length', size)
    response.header(
      'Content-Disposition',
      contentDisposition(inline ? 'inline' : 'attachment', attachment.originalName)
    )
    response.header('X-Content-Type-Options', 'nosniff')
    response.header('Content-Security-Policy', POLICY)
    // Not kept by the browser, so that it cannot be opened after signing out
    response.header('Cache-Control', 'private, no-store')
    response.stream(stream)
  }
}
