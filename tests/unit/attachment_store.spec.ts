import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import { Disk } from '@adonisjs/drive'
import { test } from '@japa/runner'
import { attachmentMessages } from '#services/attachments/attachment_rules'
import { openFile, removeFiles, storeFiles } from '#services/attachments/attachment_store_service'
import {
  attachmentsPath,
  openAttachment,
  saveWithAttachments,
} from '#services/attachments/attachment_service'
import { today } from '#utils/dates'
import { createEntry, updateEntry, type EntryInput } from '#services/ledger/ledger_service'
import { freePort, proxyTo, until, wait } from '#tests/helpers/app_process'
import { createPerson, memberFor } from '#tests/helpers/households'
import { createAccount, createCategory } from '#tests/helpers/ledger'
import {
  errorLines,
  limitStore,
  storedInBucket,
  useBucket,
  useStore,
} from '#tests/helpers/s3_store'
import { randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import AttachmentException from '#exceptions/attachment_exception'
import StoreUnavailableException from '#exceptions/store_unavailable_exception'

type Group = Parameters<Parameters<typeof test.group>[1]>[0]

const MB = 1024 * 1024
const UUID = /^[0-9a-f-]{36}$/

/** Files as a request leaves them, with names to store them under */
function useFiles(group: Group) {
  let folder: string
  group.setup(async () => {
    folder = await mkdtemp(join(tmpdir(), 'meowth-test-source-'))
    return () => rm(folder, { recursive: true, force: true })
  })

  return async (count = 1, size = 1000) => {
    const content = randomBytes(size)
    content.write('%PDF-1.4')
    const tmpPath = join(folder, randomUUID())
    await writeFile(tmpPath, content)
    return Array.from({ length: count }, (_, index) => ({
      content,
      tmpPath,
      name: `${index}.pdf`,
      size,
      storagePath: randomUUID(),
    }))
  }
}

async function contentOf(storagePath: string) {
  const file = await openFile(storagePath)
  return Buffer.concat(await file!.stream.toArray())
}

/** A store that answers as the test says, once it has a whole request */
async function fakeStore(
  cleanup: Parameters<typeof proxyTo>[2],
  answer: (request: IncomingMessage, response: ServerResponse) => unknown
) {
  const server = createServer((request, response) => {
    request.resume().on('end', () => answer(request, response))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup(() => {
    server.closeAllConnections()
    server.close()
  })

  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** Milliseconds, and what was thrown */
async function failureOf(work: Promise<unknown>) {
  const start = performance.now()
  const error = await work.then(
    () => null,
    (thrown) => thrown
  )

  return { error, time: performance.now() - start }
}

async function person() {
  const member = memberFor(await createPerson())
  const account = await createAccount({ userId: member.id })
  const { id: categoryId } = await createCategory({ householdId: member.householdId })
  const input: EntryInput = {
    type: 'expense',
    amount: 100,
    date: today(),
    note: null,
    fromAccountId: account.id,
    categoryId,
  }

  return { member, input }
}

const useFolder = (group: Group) =>
  group.each.setup(() => () => rm(attachmentsPath(), { recursive: true, force: true }))

/** The same for both kinds of store */
for (const { name, use, stored } of [
  { name: 'a folder', use: useFolder, stored: () => readdir(attachmentsPath()).catch(() => []) },
  { name: 'a bucket', use: useBucket, stored: storedInBucket },
]) {
  test.group(`Attachment store | ${name}`, (group) => {
    const newFiles = useFiles(group)
    use(group)
    group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

    test('stores files under their random names, and opens and removes them', async ({
      assert,
    }) => {
      const files = await newFiles(10, 3 * MB + 7)
      const [{ content }] = files

      await storeFiles(files)

      const names = files.map((file) => file.storagePath)
      assert.sameMembers(await stored(), names)
      const opened = await openFile(names[4])
      const { size, stream } = opened!
      assert.equal(size, content.length)
      assert.isTrue(Buffer.concat(await stream.toArray()).equals(content))

      await removeFiles(names.slice(1))
      assert.deepEqual(await stored(), [names[0]])
      assert.isNull(await openFile(names[1]))
    })

    test('keeps a name inside the store', async ({ assert }) => {
      const files = await newFiles()
      const [{ content }] = files
      const inside = files[0].storagePath

      await storeFiles([{ ...files[0], storagePath: `../../elsewhere/${inside}` }])

      assert.deepEqual(await stored(), [inside])
      const kept = await contentOf(`/etc/${inside}`)
      assert.isTrue(kept.equals(content))
      await removeFiles([`../${inside}`])
      assert.isEmpty(await stored())
    })

    test('a missing file is null, and removing it again is no error', async ({
      assert,
      cleanup,
    }) => {
      const lines = errorLines(cleanup)

      assert.isNull(await openFile(randomUUID()))
      await removeFiles([randomUUID()])

      assert.isEmpty(lines)
    })

    test('saves, opens and replaces the files of an entry', async ({ assert }) => {
      const { member, input } = await person()
      const files = await newFiles(2)
      const [{ content }] = files

      const entry = await saveWithAttachments(
        (client) => createEntry(input, member, { client }),
        { add: files, removeIds: [] },
        member
      )
      const [first, second] = await Attachment.query().orderBy('id')
      assert.match(first.storagePath, UUID)
      const opened = await openAttachment(member, first.id)
      assert.equal(opened!.size, content.length)
      assert.isTrue(Buffer.concat(await opened!.stream.toArray()).equals(content))

      await saveWithAttachments(
        (client) => updateEntry(entry.id, input, member, { client }),
        { add: [], removeIds: [first.id] },
        member
      )
      assert.deepEqual(await stored(), [second.storagePath])
    })

    test('a failed commit leaves nothing behind', async ({ assert }) => {
      const { member, input } = await person()
      const files = await newFiles(5)

      const { error } = await failureOf(
        saveWithAttachments(
          async (client) => {
            const entry = await createEntry(input, member, { client })
            // Stored before the transaction, so all are there by now
            assert.lengthOf(await stored(), 5)
            client.commit = async () => {
              throw new Error('No commit')
            }
            return entry
          },
          { add: files, removeIds: [] },
          member
        )
      )

      assert.equal(error.message, 'No commit')
      assert.isEmpty(await stored())
    })
  })
}

test.group('Attachment store | the folder', (group) => {
  const newFiles = useFiles(group)
  useFolder(group)

  test('nobody else on the machine can read it, and no file is replaced', async ({
    assert,
    cleanup,
  }) => {
    errorLines(cleanup)
    const files = await newFiles()
    await storeFiles(files)

    const mode = async (path: string) => {
      const found = await stat(path)
      return found.mode & 0o777
    }
    assert.equal(await mode(attachmentsPath()), 0o700)
    assert.equal(await mode(join(attachmentsPath(), files[0].storagePath)), 0o600)
    const disk = await app.container.make(Disk)
    await assert.rejects(() => disk.put(files[0].storagePath, 'other'))
  })

  test('one that cannot be written to is not available', async ({ assert, cleanup }) => {
    errorLines(cleanup)
    const files = await newFiles()
    await storeFiles(files)
    await chmod(attachmentsPath(), 0o500)
    cleanup(() => chmod(attachmentsPath(), 0o700))

    const { error } = await failureOf(storeFiles(await newFiles()))

    assert.instanceOf(error, StoreUnavailableException)
  })

  test('Drive adds no route and makes no links', async ({ assert }) => {
    router.commit()
    const routes = Object.values(router.toJSON()).flat()
    assert.isNotEmpty(routes)
    assert.isEmpty(routes.filter(({ name }) => name?.startsWith('drive.')))
    assert.deepEqual(
      routes.filter(({ pattern }) => /attach|storage|drive|\*/.test(pattern)).map((r) => r.pattern),
      ['/attachments/:id']
    )
    const disk = await app.container.make(Disk)
    await assert.rejects(() => disk.getUrl('a'))
    await assert.rejects(() => disk.getSignedUrl('a'))
  })
})

test.group('Attachment store | a bucket that is not available', (group) => {
  const newFiles = useFiles(group)
  useBucket(group)
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  const toBucket = async (cleanup: Parameters<typeof proxyTo>[2]) => {
    const proxy = await proxyTo('127.0.0.1', 8333, cleanup)
    useStore(cleanup, { endpoint: `http://127.0.0.1:${proxy.port}` })
    return proxy
  }

  /** Saves an entry with these files, and says whether its transaction was started */
  async function save(files: Awaited<ReturnType<typeof newFiles>>) {
    const { member, input } = await person()
    let began = false
    const saving = saveWithAttachments(
      (client) => {
        began = true
        return createEntry(input, member, { client })
      },
      { add: files, removeIds: [] },
      member
    )
    const result = await failureOf(saving)

    return { ...result, began, member, input }
  }

  for (const { name, changes } of [
    { name: 'a bucket that does not exist', changes: { bucket: 'meowth-test-none' } },
    { name: 'a wrong key', changes: { key: 'nobody-knows' } },
    { name: 'a wrong secret', changes: { secret: 'not-the-secret' } },
  ]) {
    test(`${name} is no missing file, and logs nothing secret`, async ({ assert, cleanup }) => {
      const files = await newFiles()
      await storeFiles(files)
      useStore(cleanup, changes)
      const lines = errorLines(cleanup)

      const opening = await failureOf(openFile(files[0].storagePath))
      const saving = await save(await newFiles())

      assert.instanceOf(opening.error, StoreUnavailableException)
      assert.instanceOf(saving.error, AttachmentException)
      assert.isFalse(saving.began)
      assert.isAtLeast(lines.length, 2)
      for (const line of [...lines, JSON.stringify(opening.error), opening.error.stack]) {
        assert.notMatch(line, /nobody-knows|not-the-secret|meowth-secret|signature=|credential=/i)
        assert.notInclude(line, '127.0.0.1')
      }
    })
  }

  /** SeaweedFS does not do this, but AWS does */
  test('one that repeats the key in its answers does not get it into the log', async ({
    assert,
    cleanup,
  }) => {
    const lines = errorLines(cleanup)
    const url = await fakeStore(cleanup, ({ method }, response) => {
      const body =
        '<Error><Code>InvalidAccessKeyId</Code><Message>No such key: SAIDBACK</Message>' +
        '<AWSAccessKeyId>SAIDBACK</AWSAccessKeyId></Error>'
      response.writeHead(403, { 'content-type': 'application/xml' })
      response.end(method === 'HEAD' ? undefined : body)
    })
    useStore(cleanup, { endpoint: url })

    await removeFiles([`${randomUUID()}.pdf`])

    assert.lengthOf(lines, 1)
    assert.include(lines[0], 'InvalidAccessKeyId')
    assert.notInclude(lines[0], 'SAIDBACK')
  })

  test('one that is down refuses files, and nothing else', async ({ assert, cleanup }) => {
    const mine = await save(await newFiles(2))
    const old = await Attachment.query().orderBy('id')
    const kept = await storedInBucket()
    const lines = errorLines(cleanup)
    useStore(cleanup, { endpoint: `http://127.0.0.1:${await freePort()}` })

    const { error, time, began } = await save(await newFiles())
    assert.instanceOf(error, AttachmentException)
    assert.equal(error.field, 'attachments')
    assert.equal(error.message, attachmentMessages.unavailable)
    assert.isFalse(began)
    assert.isBelow(time, 2000)
    assert.lengthOf(await Transaction.all(), 1)
    assert.lengthOf(await Attachment.all(), 2)

    await assert.rejects(() => openAttachment(mine.member, old[0].id), StoreUnavailableException)
    // Someone without rights learns nothing, and neither does who asks for no file
    assert.isNull(await openAttachment(memberFor(await createPerson()), 999_999))

    // Without new files, also while removing one
    lines.length = 0
    const [{ id }] = await Transaction.all()
    await saveWithAttachments(
      (client) => updateEntry(id, { ...mine.input, amount: 5 }, mine.member, { client }),
      { add: [], removeIds: [old[0].id] },
      mine.member
    )
    assert.lengthOf(await Attachment.all(), 1)
    assert.sameMembers(await storedInBucket(), kept)
    assert.lengthOf(lines, 1)
    assert.include(lines[0], old[0].storagePath)
    assert.include(lines[0], 'ECONNREFUSED')
  })

  test('one that hangs is given up in time, before anything is sent', async ({
    assert,
    cleanup,
  }) => {
    limitStore(cleanup, { answer: 400 })
    errorLines(cleanup)
    const files = await newFiles(10)
    await storeFiles(files)
    const proxy = await toBucket(cleanup)
    proxy.silence()

    const saving = await save(await newFiles(10))
    const opening = await failureOf(openFile(files[0].storagePath))
    const lines = errorLines(cleanup)
    const removing = await failureOf(removeFiles(files.map((file) => file.storagePath)))

    assert.instanceOf(saving.error, AttachmentException)
    assert.instanceOf(opening.error, StoreUnavailableException)
    assert.isNull(removing.error)
    // Not once for each file
    for (const { time } of [saving, opening, removing]) {
      assert.isAtLeast(time, 350)
      assert.isBelow(time, 1200)
    }
    for (const { storagePath } of files) assert.include(lines.join(), storagePath)
    await until('its connections to close', () => proxy.connections() === 0, 3000)
  })

  test('one that stops during the uploads leaves no entry, and logs what may be there', async ({
    assert,
    cleanup,
  }) => {
    limitStore(cleanup, { answer: 400, upload: 600, uploadPerMB: 0 })
    const lines = errorLines(cleanup)
    const proxy = await toBucket(cleanup)
    // The first question is answered with less than this, and an upload with more
    proxy.stopAnswers(400)

    const { error, time, began } = await save(await newFiles(10))

    assert.instanceOf(error, AttachmentException)
    assert.isFalse(began)
    assert.isBelow(time, 2500)
    assert.lengthOf(await Transaction.all(), 0)
    assert.lengthOf(await Attachment.all(), 0)
    // The removals got no answer either, but did arrive
    assert.isEmpty(await storedInBucket())
    const given = lines.filter((line) => line.includes('may still arrive'))
    assert.lengthOf(given, 3)
  })

  test('one that refuses an upload half way keeps none of the others', async ({
    assert,
    cleanup,
  }) => {
    const lines = errorLines(cleanup)
    const names = new Set<string>()
    let uploads = 0
    const url = await fakeStore(cleanup, ({ method, url: path }, response) => {
      const name = path!.split('/').pop()!.split('?')[0]
      if (method === 'DELETE') names.delete(name)
      if (method !== 'PUT') return void response.writeHead(method === 'DELETE' ? 204 : 404).end()
      if (++uploads === 5) return void response.writeHead(403).end()
      names.add(name)
      response.writeHead(200).end()
    })
    useStore(cleanup, { endpoint: url })

    const { error, began } = await save(await newFiles(10))

    assert.instanceOf(error, AttachmentException)
    assert.isFalse(began)
    assert.isEmpty(names)
    assert.isBelow(uploads, 10)
    assert.lengthOf(lines, 1)
    assert.include(lines[0], '403')
    assert.notInclude(lines[0], 'may still arrive')
  })

  test('all uploads of a request have one time limit together', async ({ assert, cleanup }) => {
    limitStore(cleanup, { answer: 400, upload: 60_000, uploads: 500 })
    errorLines(cleanup)
    const proxy = await toBucket(cleanup)
    proxy.stopAnswers(400)

    const { error, time } = await save(await newFiles(10))

    assert.instanceOf(error, AttachmentException)
    assert.isBelow(time, 2500)
  })

  test('an upload is not cut off by the limit for answers', async ({ assert, cleanup }) => {
    const url = await fakeStore(cleanup, async ({ method }, response) => {
      if (method === 'PUT') await wait(800)
      response.writeHead(method === 'PUT' ? 200 : 404).end()
    })
    limitStore(cleanup, { answer: 300 })
    useStore(cleanup, { endpoint: url })

    await assert.doesNotReject(async () => storeFiles(await newFiles(4)))
  })

  test('a file that stops half way ends with an error', async ({ assert, cleanup }) => {
    limitStore(cleanup, { stall: 400 })
    const lines = errorLines(cleanup)
    const files = await newFiles(1, 8 * MB)
    await storeFiles(files)
    const proxy = await toBucket(cleanup)
    proxy.stopAnswers(3 * MB)

    const file = (await openFile(files[0].storagePath))!
    const { error, time } = await failureOf(file.stream.toArray())

    assert.equal(error.code, 'E_STALLED')
    assert.isBelow(time, 2000)
    assert.lengthOf(lines, 1)
    assert.include(lines[0], files[0].storagePath)
    await until('its connection to close', () => proxy.connections() === 0, 3000)
  })

  test('a slow reader gets the whole file', async ({ assert, cleanup }) => {
    // Time enough for a store on a busy machine
    limitStore(cleanup, { answer: 1500, stall: 1500 })
    const files = await newFiles(1, 8 * MB)
    const [{ content }] = files
    await storeFiles(files)
    const { stream } = (await openFile(files[0].storagePath))!

    const pieces: Buffer[] = []
    for await (const piece of stream) {
      // Longer than both limits
      if (pieces.length < 2) await wait(2000)
      pieces.push(piece)
    }

    assert.isTrue(Buffer.concat(pieces).equals(content))
  })

  test('a reader that goes away closes the connection', async ({ assert, cleanup }) => {
    const lines = errorLines(cleanup)
    const files = await newFiles(1, 8 * MB)
    await storeFiles(files)
    const proxy = await toBucket(cleanup)
    // It is waiting for the store at that moment
    proxy.stopAnswers(2 * MB)

    const { stream } = (await openFile(files[0].storagePath))!
    stream.resume()
    await wait(200)
    assert.isAbove(proxy.connections(), 0)
    stream.destroy()

    await until('the connection to close', () => proxy.connections() === 0, 2000)
    assert.isEmpty(lines)
  })

  test('no transaction is open while the store is waited for', async ({ assert, cleanup }) => {
    limitStore(cleanup, { answer: 700 })
    errorLines(cleanup)
    const proxy = await toBucket(cleanup)
    proxy.silence()
    const { transaction } = db
    let transactions = 0
    db.transaction = ((...args: Parameters<typeof transaction>) => {
      transactions++
      return transaction.apply(db, args)
    }) as typeof transaction
    cleanup(() => void (db.transaction = transaction))

    const { error } = await save(await newFiles())

    assert.instanceOf(error, AttachmentException)
    assert.equal(transactions, 0)
  })
})
