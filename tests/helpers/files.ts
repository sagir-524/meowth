/** Small files of every kind, made in code */
import { crc32, deflateRawSync } from 'node:zlib'

const bytes = (text: string) => Buffer.from(text, 'latin1')
const padded = (start: string) => Buffer.concat([bytes(start), Buffer.alloc(32, 1)])

/** A zip of these entries, compressed as Office does */
export function zip(entries: Record<string, string>) {
  const files: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0

  for (const [name, content] of Object.entries(entries)) {
    const data = deflateRawSync(content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(content), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(content.length, 22)
    local.writeUInt16LE(name.length, 26)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc32(content), 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)

    files.push(local, bytes(name), data)
    directory.push(central, bytes(name))
    offset += 30 + name.length + data.length
  }

  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(entries).length, 8)
  end.writeUInt16LE(Object.keys(entries).length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(offset, 16)

  return Buffer.concat([...files, list, end])
}

export function office(part: string, declared: string) {
  return zip({
    '[Content_Types].xml': `<Types><Override ContentType="application/vnd.openxmlformats-officedocument.${declared}"/></Types>`,
    [part]: '<document/>',
  })
}

/** An OLE compound file with these streams at its top level */
export function ole(...streams: string[]) {
  const header = Buffer.alloc(512, 0xff)
  header.fill(0, 0, 76)
  bytes('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1').copy(header)
  header.writeUInt16LE(9, 30)
  header.writeUInt32LE(1, 48)
  header.writeUInt32LE(0xfffffffe, 68)
  header.writeUInt32LE(0, 72)
  header.writeUInt32LE(0, 76)

  const table = Buffer.alloc(512, 0xff)
  table.writeUInt32LE(0xfffffffd, 0)
  table.writeUInt32LE(0xfffffffe, 4)

  const directory = Buffer.alloc(512)
  ;['Root Entry', ...streams].forEach((name, index) => {
    const entry = directory.subarray(index * 128, (index + 1) * 128)
    entry.write(name, 'utf16le')
    entry.writeUInt16LE((name.length + 1) * 2, 64)
    entry[66] = index === 0 ? 5 : 2
    entry.writeUInt32LE(0xffffffff, 68)
    // Each stream is the right sibling of the one before
    entry.writeUInt32LE(index > 0 && index < streams.length ? index + 1 : 0xffffffff, 72)
    entry.writeUInt32LE(index === 0 && streams.length ? 1 : 0xffffffff, 76)
  })

  return Buffer.concat([header, table, directory])
}

const isoBrand = (major: string, compatible: string) =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 16 + compatible.length]),
    bytes(`ftyp${major}\0\0\0\0${compatible}`),
    Buffer.alloc(16),
  ])

const ooxml = 'application/vnd.openxmlformats-officedocument'

export const samples = [
  { name: 'a.jpg', type: 'image/jpeg', content: padded('\xff\xd8\xff\xe0') },
  { name: 'a.png', type: 'image/png', content: padded('\x89PNG\r\n\x1a\n') },
  { name: 'a.gif', type: 'image/gif', content: padded('GIF89a') },
  { name: 'a.webp', type: 'image/webp', content: padded('RIFF\x20\0\0\0WEBPVP8 ') },
  { name: 'a.heic', type: 'image/heic', content: isoBrand('heic', 'mif1heic') },
  { name: 'a.heif', type: 'image/heif', content: isoBrand('mif1', 'mif1') },
  { name: 'a.pdf', type: 'application/pdf', content: bytes('%PDF-1.4\n%%EOF\n') },
  {
    name: 'a.docx',
    type: `${ooxml}.wordprocessingml.document`,
    content: office('word/document.xml', 'wordprocessingml.document.main+xml'),
  },
  {
    name: 'a.xlsx',
    type: `${ooxml}.spreadsheetml.sheet`,
    content: office('xl/workbook.xml', 'spreadsheetml.sheet.main+xml'),
  },
  {
    name: 'a.pptx',
    type: `${ooxml}.presentationml.presentation`,
    content: office('ppt/presentation.xml', 'presentationml.presentation.main+xml'),
  },
  { name: 'a.doc', type: 'application/msword', content: ole('WordDocument', '1Table') },
  { name: 'a.xls', type: 'application/vnd.ms-excel', content: ole('Workbook') },
  { name: 'a.ppt', type: 'application/vnd.ms-powerpoint', content: ole('PowerPoint Document') },
]

export const fakes = [
  { case: 'HTML named as a photo', name: 'x.jpg', content: bytes('<!DOCTYPE html><script>') },
  { case: 'SVG', name: 'x.svg', content: bytes('<svg xmlns="http://www.w3.org/2000/svg"/>') },
  { case: 'SVG named as a PNG', name: 'x.png', content: bytes('<?xml version="1.0"?><svg/>') },
  { case: 'plain text as a PDF', name: 'x.pdf', content: bytes('hello') },
  { case: 'a plain zip', name: 'x.docx', content: zip({ 'a.txt': 'hello' }) },
  {
    case: 'a zip with only the Word file name',
    name: 'y.docx',
    content: zip({ 'word/document.xml': '<a/>' }),
  },
  {
    case: 'a macro-enabled workbook',
    name: 'x.xlsx',
    content: office('xl/workbook.xml', 'spreadsheetml.sheet.macroEnabled.main+xml'),
  },
  { case: 'another OLE file', name: 'x.doc', content: ole('__properties_version1.0') },
  { case: 'a cut-off OLE file', name: 'y.doc', content: ole('WordDocument').subarray(0, 600) },
  { case: 'an AVIF picture', name: 'x.heic', content: isoBrand('avif', 'mif1') },
  { case: 'a video', name: 'x.heif', content: isoBrand('isom', 'mp42') },
]
