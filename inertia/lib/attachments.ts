/** Attachments in the interface. The limits and messages are the server's. */
// Written to run in the browser too, like the money rules
// eslint-disable-next-line @adonisjs/no-backend-import-in-frontend
import { ATTACHMENT_TYPES, attachmentMessages } from '#services/attachments/attachment_rules'
// eslint-disable-next-line @adonisjs/no-backend-import-in-frontend
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_SIZE } from '#services/attachments/attachment_rules'

export { attachmentMessages, MAX_ATTACHMENTS }

const types: string[] = Object.keys(ATTACHMENT_TYPES)
const extensions: string[] = Object.values(ATTACHMENT_TYPES).flat()

/** For the file chooser */
export const ACCEPT = [...types, ...extensions.map((extension) => `.${extension}`)].join(',')

/**
 * What is wrong with a file before it is sent, or null. The server looks at the
 * content and has the last word.
 */
export function refusal(file: File) {
  const extension = file.name.split('.').pop()!.toLowerCase()
  if (file.size === 0) return attachmentMessages.empty(file.name)
  if (file.size > MAX_ATTACHMENT_SIZE) return attachmentMessages.tooLarge(file.name)
  if (!types.includes(file.type) && !extensions.includes(extension)) {
    return attachmentMessages.wrongType(file.name)
  }
  return null
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
