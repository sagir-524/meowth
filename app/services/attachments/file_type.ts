/**
 * Tells what a file is from its content alone, never from its name or from what
 * the browser said. Only the types that can be attached are known.
 */
import { inflateRawSync } from 'node:zlib'
import type { AttachmentType } from '#services/attachments/attachment_rules'

export function detectType(file: Buffer): AttachmentType | null {
  const starts = (bytes: string, at = 0) =>
    file.subarray(at, at + bytes.length).equals(Buffer.from(bytes, 'latin1'))

  if (starts('\xff\xd8\xff')) return 'image/jpeg'
  if (starts('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (starts('GIF87a') || starts('GIF89a')) return 'image/gif'
  if (starts('RIFF') && starts('WEBP', 8)) return 'image/webp'
  if (starts('%PDF-')) return 'application/pdf'
  if (starts('ftyp', 4)) return heifType(file)

  try {
    if (starts('PK\x03\x04')) return officeZipType(file)
    if (starts('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')) return oldOfficeType(file)
  } catch {
    // A damaged or made-up container points outside itself
  }

  return null
}

const HEIC_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx']

/** HEIC and HEIF photos. AVIF and videos use the same container. */
function heifType(file: Buffer): AttachmentType | null {
  if (file.length < 16) return null

  const end = Math.min(file.readUInt32BE(0), file.length, 256)
  const major = file.toString('latin1', 8, 12)
  const compatible: string[] = []
  for (let at = 16; at + 4 <= end; at += 4) compatible.push(file.toString('latin1', at, at + 4))

  if ([major, ...compatible].some((brand) => brand === 'avif' || brand === 'avis')) return null
  if (HEIC_BRANDS.includes(major)) return 'image/heic'
  return major === 'mif1' || major === 'msf1' ? 'image/heif' : null
}

/** The main part of each Office document, and what the package must call it */
const OFFICE_PARTS = [
  {
    part: 'word/document.xml',
    declared: 'wordprocessingml.document.main+xml',
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  {
    part: 'xl/workbook.xml',
    declared: 'spreadsheetml.sheet.main+xml',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
  {
    part: 'ppt/presentation.xml',
    declared: 'presentationml.presentation.main+xml',
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  },
] as const

/**
 * A Word, Excel or PowerPoint file is a zip that lists its main part and says
 * what it is in "[Content_Types].xml". Any other zip is refused, and so are
 * macro-enabled documents and templates, which declare other types.
 */
function officeZipType(file: Buffer): AttachmentType | null {
  const entries = zipEntries(file)
  const types = entries.get('[Content_Types].xml')
  if (!types) return null

  const xml = unzip(file, types)
  const office = OFFICE_PARTS.find(
    ({ part, declared }) =>
      entries.has(part) && xml.includes(`application/vnd.openxmlformats-officedocument.${declared}`)
  )

  return office?.type ?? null
}

type ZipEntry = { method: number; size: number; offset: number }

/** Reads the list at the end of a zip */
function zipEntries(file: Buffer) {
  const end = file.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  const entries = new Map<string, ZipEntry>()
  if (end < 0 || end < file.length - 65_557) return entries

  const count = file.readUInt16LE(end + 10)
  let at = file.readUInt32LE(end + 16)
  for (let index = 0; index < count; index++) {
    if (file.readUInt32LE(at) !== 0x02014b50) break

    const nameLength = file.readUInt16LE(at + 28)
    entries.set(file.toString('utf8', at + 46, at + 46 + nameLength), {
      method: file.readUInt16LE(at + 10),
      size: file.readUInt32LE(at + 20),
      offset: file.readUInt32LE(at + 42),
    })
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32)
  }

  return entries
}

function unzip(file: Buffer, { method, size, offset }: ZipEntry) {
  const start = offset + 30 + file.readUInt16LE(offset + 26) + file.readUInt16LE(offset + 28)
  const data = file.subarray(start, start + size)
  if (method === 0) return data.toString('utf8')

  return inflateRawSync(data, { maxOutputLength: 1024 * 1024 }).toString('utf8')
}

const OLD_OFFICE_STREAMS: Record<string, AttachmentType> = {
  'WordDocument': 'application/msword',
  'Workbook': 'application/vnd.ms-excel',
  'Book': 'application/vnd.ms-excel',
  'PowerPoint Document': 'application/vnd.ms-powerpoint',
}

/**
 * DOC, XLS and PPT are OLE compound files, as installers and mail messages are
 * too. Each has a stream of its own name at the top level. Streams further down
 * are documents embedded in another, so they are not looked at.
 */
function oldOfficeType(file: Buffer): AttachmentType | null {
  const shift = file.readUInt16LE(30)
  if (shift !== 9 && shift !== 12) return null

  const sectorSize = 1 << shift
  const perSector = sectorSize / 4
  const offsetOf = (sector: number) => (sector + 1) * sectorSize
  const isSector = (sector: number) => sector < file.length / sectorSize

  // Which sectors hold the table of sector chains: 109 are listed in the
  // header, and large files list the rest in further sectors
  const tables: number[] = []
  for (let index = 0; index < 109; index++) tables.push(file.readUInt32LE(76 + index * 4))
  let more = file.readUInt32LE(68)
  for (let count = 0; isSector(more) && count < 100; count++) {
    for (let index = 0; index < perSector - 1; index++) {
      tables.push(file.readUInt32LE(offsetOf(more) + index * 4))
    }
    more = file.readUInt32LE(offsetOf(more) + sectorSize - 4)
  }

  const next = (sector: number) =>
    file.readUInt32LE(offsetOf(tables[Math.floor(sector / perSector)]) + (sector % perSector) * 4)

  const directory: Buffer[] = []
  const seen = new Set<number>()
  for (let sector = file.readUInt32LE(48); isSector(sector); sector = next(sector)) {
    if (seen.has(sector)) return null
    seen.add(sector)
    for (let at = 0; at < sectorSize; at += 128) {
      directory.push(file.subarray(offsetOf(sector) + at, offsetOf(sector) + at + 128))
    }
  }

  // The first entry is the root. Its children form a tree of siblings.
  const waiting = directory[0] ? [directory[0].readUInt32LE(76)] : []
  const visited = new Set<number>()
  while (waiting.length > 0) {
    const index = waiting.pop()!
    const entry = directory[index]
    if (!entry || visited.has(index)) continue
    visited.add(index)

    const name = entry.toString('utf16le', 0, Math.max(0, entry.readUInt16LE(64) - 2))
    const isStream = entry[66] === 2
    if (isStream && Object.hasOwn(OLD_OFFICE_STREAMS, name)) return OLD_OFFICE_STREAMS[name]
    waiting.push(entry.readUInt32LE(68), entry.readUInt32LE(72))
  }

  return null
}
