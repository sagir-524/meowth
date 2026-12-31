import db from '@adonisjs/lucid/services/db'
import Attachment from '#models/attachment'
import { test } from '@japa/runner'
import { detectType } from '#services/attachments/file_type'
import { createEntry, updateEntry, type EntryInput } from '#services/ledger/ledger_service'
import { today } from '#utils/dates'
import {
  attachmentsPath,
  cleanName,
  saveWithAttachments,
} from '#services/attachments/attachment_service'
import { contentDisposition } from '#controllers/attachments_controller'
import { createAccount, createCategory, createPerson } from '#tests/helpers/ledger'
import { fakes, samples } from '#tests/helpers/files'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removePeople, memberFor } from '#tests/helpers/households'

test.group('Attachments, types by content', () => {
  test('knows {name}')
    .with(samples)
    .run(({ assert }, { content, type }) => {
      assert.equal(detectType(content), type)
    })

  test('refuses {case}')
    .with(fakes)
    .run(({ assert }, { content }) => {
      assert.isNull(detectType(content))
    })
})

test.group('Attachments, names', () => {
  test('keeps only the name, without control characters', ({ assert }) => {
    assert.equal(cleanName('../../etc/passwd'), 'passwd')
    assert.equal(cleanName('C:\\photos\\বাজার "রসিদ"; 1.jpg'), 'বাজার "রসিদ"; 1.jpg')
    assert.equal(cleanName('a\r\nb\0\u202Egpj.exe'), 'abgpj.exe')
    assert.equal(cleanName('..'), 'file')
    assert.equal(cleanName('folder/'), 'file')
  })

  test('cuts a long name and keeps its extension', ({ assert }) => {
    const name = cleanName(`${'ক'.repeat(400)}.pdf`)

    assert.lengthOf([...name], 200)
    assert.isTrue(name.endsWith('ক.pdf'))
  })

  test('encodes a name for the download header', ({ assert }) => {
    assert.equal(
      contentDisposition('attachment', `র "a"; (1)'.pdf`),
      `attachment; filename="_ _a__ (1)'.pdf"; filename*=UTF-8''%E0%A6%B0%20%22a%22%3B%20%281%29%27.pdf`
    )
  })
})

test.group('Attachments, changes at the same time', (group) => {
  let folder: string

  group.setup(async () => {
    folder = await mkdtemp(join(tmpdir(), 'meowth-test-source-'))
    return () => rm(folder, { recursive: true, force: true })
  })

  test('cannot go over 10 files together', async ({ assert, cleanup }) => {
    // Committed for real, as two connections are needed
    const person = await createPerson()
    const account = await createAccount()
    const category = await createCategory()
    const input: EntryInput = {
      type: 'expense',
      amount: 100,
      date: today(),
      note: null,
      fromAccountId: account.id,
      categoryId: category.id,
    }
    const entry = await createEntry(input, memberFor(person))
    cleanup(async () => {
      await db.from('transactions').where('id', entry.id).delete()
      await category.delete()
      await account.delete()
      await removePeople(person.id)
      await rm(attachmentsPath(), { recursive: true, force: true })
    })

    const tmpPath = join(folder, 'a.pdf')
    await writeFile(tmpPath, '%PDF-1.4')
    const add = Array.from({ length: 6 }, () => ({ tmpPath, name: 'a.pdf', size: 8 }))

    const locked = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const first = saveWithAttachments(
      async (client) => {
        const saved = await updateEntry(entry.id, input, memberFor(person), { client })
        locked.resolve()
        await gate.promise
        return saved
      },
      { add, removeIds: [] },
      memberFor(person)
    )
    await locked.promise
    const second = saveWithAttachments(
      (client) => updateEntry(entry.id, input, memberFor(person), { client }),
      { add, removeIds: [] },
      memberFor(person)
    )
    const settled = Promise.allSettled([first, second])

    // The second must be waiting for the first before the first goes on
    let waiting = false
    for (let attempt = 0; attempt < 300 && !waiting; attempt++) {
      const { rows } = await db.rawQuery(
        `select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`
      )
      waiting = rows.length > 0
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10))
    }
    gate.resolve()

    const results = await settled
    assert.isTrue(waiting)
    assert.deepEqual(
      results.map((result) => result.status),
      ['fulfilled', 'rejected']
    )
    assert.lengthOf(await Attachment.query().where('transactionId', entry.id), 6)
    assert.lengthOf(await readdir(attachmentsPath()), 6)
  })
})
