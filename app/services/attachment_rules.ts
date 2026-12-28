/**
 * The limits for attachments and the words used to refuse a file. The browser
 * imports this too, so it must stay free of server imports.
 */

export const MAX_ATTACHMENTS = 10

/** Bytes, for each file */
export const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024

/** Bytes, for all files of a household together */
export const MAX_HOUSEHOLD_STORAGE = 500 * 1024 * 1024

/**
 * What can be attached. The server decides by a file's content. The extensions
 * are for the file chooser and for a first check in the browser.
 */
export const ATTACHMENT_TYPES = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/heic': ['heic'],
  'image/heif': ['heif'],
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
  'application/msword': ['doc'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.ms-powerpoint': ['ppt'],
} as const

export type AttachmentType = keyof typeof ATTACHMENT_TYPES

export const attachmentMessages = {
  tooMany: (name: string) =>
    `"${name}" is one file too many. An entry can have up to ${MAX_ATTACHMENTS}`,
  tooLarge: (name: string) => `"${name}" is larger than 10 MB`,
  empty: (name: string) => `"${name}" is empty`,
  wrongType: (name: string) =>
    `"${name}" cannot be attached. Use a photo, PDF, Word, Excel or PowerPoint file`,
  tooLargeTogether: (name: string) => `The files are too large to send together, at "${name}"`,
  // These two must not say how much is used: that counts files the person may not see
  householdFull:
    'There is no room for this. The files of a household can take up to 500 MB together. Delete some, or save without new files',
  appFull: 'Files cannot be added at the moment. You can still save without new files',
  unavailable: 'Files cannot be stored at the moment. Try again later, or save without new files',
  tooOften: (wait: string) =>
    `You sent files too many times, try again ${wait}. You can still save without new files`,
}
