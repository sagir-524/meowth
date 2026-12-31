import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import Attachment from '#models/attachment'
import AttachmentsOrphans from '../../commands/attachments_orphans.js'
import { test } from '@japa/runner'
import { Disk } from '@adonisjs/drive'
import {
  findOrphans,
  ORPHAN_RULES,
  RefusedError,
  removeOrphans,
} from '#services/attachments/attachment_orphan_service'
import { storeFiles } from '#services/attachments/attachment_store_service'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { today } from '#utils/dates'
import type { Listing } from '#services/attachments/attachment_disks'
import { createEntry } from '#services/ledger/ledger_service'
import { freePort } from '#tests/helpers/app_process'
import { createPerson, memberFor } from '#tests/helpers/households'
import { createAccount, createCategory } from '#tests/helpers/ledger'
import { storedInBucket, useBucket, useStore } from '#tests/helpers/s3_store'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Group = Parameters<Parameters<typeof test.group>[1]>[0]
type Cleanup = (undo: () => void) => void

const DAY = 24 * 60 * 60 * 1000
const CONTENT = '%PDF-1.4 orphan'

/** A bucket dates its files itself, so tests move the age that counts instead */
function changeRules(cleanup: Cleanup, changes: Partial<typeof ORPHAN_RULES>) {
  const before = { ...ORPHAN_RULES }
  Object.assign(ORPHAN_RULES, changes)
  cleanup(() => Object.assign(ORPHAN_RULES, before))
}

/** Every file that is there now counts as old */
const allAreOld = (cleanup: Cleanup) => changeRules(cleanup, { olderThan: -60_000 })

let source: string

/** Stores files as a save does, without rows */
async function store(count = 1, name: () => string = randomUUID) {
  const tmpPath = join(source, randomUUID())
  await writeFile(tmpPath, CONTENT)
  const files = Array.from({ length: count }, () => ({
    tmpPath,
    size: CONTENT.length,
    storagePath: name(),
  }))
  await storeFiles(files)
  return files.map((file) => file.storagePath)
}

async function person() {
  const member = memberFor(await createPerson())
  const account = await createAccount({ userId: member.id })
  const { id: categoryId } = await createCategory({ householdId: member.householdId })
  const entry = await createEntry(
    {
      type: 'expense',
      amount: 500,
      date: today(),
      note: null,
      fromAccountId: account.id,
      categoryId,
    },
    member
  )

  return (storagePath: string) =>
    Attachment.create({
      transactionId: entry.id,
      originalName: 'Salary of June.pdf',
      mimeType: 'application/pdf',
      size: CONTENT.length,
      storagePath,
      uploadedBy: member.id,
    })
}

/** Stored files that the database knows, and the ids of their rows */
async function known(attach: Awaited<ReturnType<typeof person>>, count = 1) {
  const names = await store(count)
  const ids: number[] = []
  for (const name of names) {
    const row = await attach(name)
    ids.push(row.id)
  }
  return { names, ids }
}

async function runCommand(flags: string[] = [], answer?: boolean) {
  const ace = await app.container.make('ace')
  const command = await ace.create(AttachmentsOrphans, flags)
  command.hasTerminal = () => answer !== undefined
  if (answer !== undefined) {
    const trap = command.prompt.trap('Remove 1 file for good?')
    if (answer) trap.accept()
    else trap.reject()
  }
  await command.exec()

  const output = command.logger
    .getLogs()
    .map((line) => line.message)
    .join('\n')
  return { command, output }
}

function useSetup(group: Group) {
  group.setup(async () => {
    source = await mkdtemp(join(tmpdir(), 'meowth-test-source-'))
    return () => rm(source, { recursive: true, force: true })
  })
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(async () => {
    const ace = await app.container.make('ace')
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })
}

/** The folder of the run, empty for each test */
function useFolder(group: Group) {
  const empty = () => rm(attachmentsPath(), { recursive: true, force: true })
  group.each.setup(async () => {
    await empty()
    await mkdir(attachmentsPath(), { recursive: true })
    return empty
  })
}

for (const { name, use, stored, where } of [
  {
    name: 'a folder',
    use: useFolder,
    stored: () => readdir(attachmentsPath()),
    where: () => `Store: the folder ${attachmentsPath()}`,
  },
  {
    name: 'a bucket',
    use: useBucket,
    stored: storedInBucket,
    where: () => 'Store: the bucket meowth-test-',
  },
]) {
  test.group(`Attachment orphans | ${name}`, (group) => {
    use(group)
    useSetup(group)

    test('lists an old orphan, and removes it only with --delete', async ({ assert, cleanup }) => {
      const attach = await person()
      const { names } = await known(attach)
      const [orphan] = await store()
      allAreOld(cleanup)

      const listed = await runCommand()

      listed.command.assertExitCode(0)
      assert.sameMembers(await stored(), [...names, orphan])
      assert.include(listed.output, orphan)
      assert.notInclude(listed.output, names[0])
      assert.include(listed.output, where())
      assert.match(listed.output, /Database: meowth_test_\S+ at 127\.0\.0\.1:5433/)
      assert.notInclude(listed.output, 'meowth-secret')
      assert.notInclude(listed.output, 'Salary')

      const removed = await runCommand(['--delete'])

      removed.command.assertExitCode(0)
      assert.include(removed.output, 'Removed 1 file, 15 bytes')
      assert.deepEqual(await stored(), names)
      assert.lengthOf(await Attachment.all(), 1)
    })

    test('keeps a file that is not a day old', async ({ assert }) => {
      const attach = await person()
      await known(attach)
      await store()

      const { command, output } = await runCommand(['--delete', '--force'])

      command.assertExitCode(0)
      assert.lengthOf(await stored(), 2)
      assert.include(output, 'younger than a day, and left alone: 1 file')
    })

    test('keeps a file whose row appears before it is removed', async ({ assert, cleanup }) => {
      const attach = await person()
      await known(attach)
      const [late, orphan] = await store(2)
      allAreOld(cleanup)
      const report = await findOrphans()
      assert.sameMembers(
        report.orphans.map((file) => file.name),
        [late, orphan]
      )

      await attach(late)
      const result = await removeOrphans(report)

      assert.deepEqual(result, { removed: { count: 1, bytes: 15 }, kept: 1, failed: 0 })
      assert.include(await stored(), late)
      assert.notInclude(await stored(), orphan)
    })

    test('goes through more than one page and batch', async ({ assert, cleanup }) => {
      const attach = await person()
      const { names } = await known(attach, 7)
      await store(5)
      // Two rows without a file, on different pages of rows
      const first = await attach(randomUUID())
      const second = await attach(randomUUID())
      allAreOld(cleanup)
      changeRules(cleanup, { page: 3, batch: 2 })

      const report = await findOrphans()

      assert.equal(report.stored.count, 12)
      assert.lengthOf(report.orphans, 5)
      assert.deepEqual(report.missing, [first.id, second.id])
      const { removed } = await removeOrphans(report)
      assert.equal(removed.count, 5)
      assert.sameMembers(await stored(), names)
    })

    test('lists the store before it asks the database', async ({ assert, cleanup }) => {
      const attach = await person()
      await known(attach)
      const [late] = await store()
      allAreOld(cleanup)
      const disk = await app.container.make(Disk)
      const driver = disk.driver as unknown as Listing
      const pages = driver.pages.bind(driver)
      // Saves that end while the list is read: one of a file in it, one of a new file
      driver.pages = async function* (size) {
        for await (const page of pages(size)) {
          await attach(late)
          await attach(randomUUID())
          yield page
        }
      }
      cleanup(() => void (driver.pages = pages))

      const report = await findOrphans()

      assert.isEmpty(report.orphans)
      assert.isEmpty(report.missing)
    })

    test('reports a row whose file is missing, and leaves it', async ({ assert }) => {
      const attach = await person()
      await known(attach)
      const row = await attach(randomUUID())

      const { command, output } = await runCommand(['--delete'])

      command.assertExitCode(0)
      assert.include(output, `Attachments whose file is missing: 1. Ids: ${row.id}`)
      assert.lengthOf(await Attachment.all(), 2)
    })

    test('a database without attachments removes nothing unless forced', async ({
      assert,
      cleanup,
    }) => {
      await store(2)
      allAreOld(cleanup)

      const listed = await runCommand()
      const refused = await runCommand(['--delete'])

      listed.command.assertExitCode(0)
      assert.include(listed.output, 'wrong database')
      refused.command.assertExitCode(1)
      assert.include(refused.output, 'no attachments at all')
      assert.lengthOf(await stored(), 2)
      const report = await findOrphans()
      await assert.rejects(() => removeOrphans(report), RefusedError)
      assert.lengthOf(await stored(), 2)

      const forced = await runCommand(['--delete', '--force'])

      forced.command.assertExitCode(0)
      assert.isEmpty(await stored())
    })

    test('a database that knows no file of the store removes nothing', async ({
      assert,
      cleanup,
    }) => {
      const attach = await person()
      await attach(randomUUID())
      await store(2)
      allAreOld(cleanup)

      const { command, output } = await runCommand(['--delete'])

      command.assertExitCode(1)
      assert.include(output, 'knows none of the files')
      assert.lengthOf(await stored(), 2)
    })

    test('removes a handful or half of the files, but not more', async ({ assert, cleanup }) => {
      const attach = await person()
      await known(attach, 4)
      await store(4)
      allAreOld(cleanup)
      changeRules(cleanup, { handful: 3 })

      // Half of them, which is more than the handful
      const { refusal: none } = await findOrphans()
      assert.isNull(none)

      await store()
      const { command, output } = await runCommand(['--delete'])

      command.assertExitCode(1)
      assert.include(output, '5 of the 9 files older than a day would be removed')
      assert.lengthOf(await stored(), 9)

      changeRules(cleanup, { handful: 5 })
      const { refusal } = await findOrphans()
      assert.isNull(refusal)
    })

    test('on a terminal asks first', async ({ assert, cleanup }) => {
      const attach = await person()
      await known(attach)
      await store()
      allAreOld(cleanup)

      const declined = await runCommand(['--delete'], false)

      declined.command.assertExitCode(0)
      assert.lengthOf(await stored(), 2)

      const accepted = await runCommand(['--delete'], true)

      accepted.command.assertExitCode(0)
      assert.lengthOf(await stored(), 1)
    })

    test('a store without any of the known files is an error', async ({ assert }) => {
      const attach = await person()
      const row = await attach(randomUUID())

      const { command, output } = await runCommand(['--delete', '--force'])

      command.assertExitCode(1)
      assert.include(output, `Ids: ${row.id}`)
      assert.include(output, 'none of the files that the database knows')
    })
  })
}

test.group('Attachment orphans | a bucket with names of others', (group) => {
  useBucket(group)
  useSetup(group)

  test('counts what others put there, and never removes it', async ({ assert, cleanup }) => {
    const attach = await person()
    const { names } = await known(attach)
    const [orphan] = await store()
    // Names that Drive's own listing throws at
    const { driver } = await app.container.make(Disk)
    for (const other of ['Tax return (Rahim).pdf', 'résumé.docx', `old/${randomUUID()}`]) {
      await driver.put(other, 'x')
    }
    allAreOld(cleanup)
    changeRules(cleanup, { page: 2 })
    const before = await storedInBucket()

    const { command, output } = await runCommand(['--delete', '--names'])

    command.assertExitCode(0)
    assert.include(output, 'left alone: 3 (files and folders)')
    assert.notInclude(output, 'Rahim')
    assert.notInclude(output, 'sum')
    assert.sameMembers(
      await storedInBucket(),
      before.filter((file) => file !== orphan)
    )
    assert.include(await storedInBucket(), names[0])
  })
})

test.group('Attachment orphans | a folder with names of others', (group) => {
  useFolder(group)
  useSetup(group)

  test('are counted, not shown and never removed', async ({ assert, cleanup }) => {
    const attach = await person()
    await known(attach)
    const [orphan] = await store()
    const folder = attachmentsPath()
    const others = [
      'Tax return (Rahim).pdf',
      'résumé.docx',
      `${randomUUID()}.bak`,
      randomUUID().toUpperCase(),
    ]
    for (const other of others) await writeFile(join(folder, other), 'x')
    await mkdir(join(folder, randomUUID()))
    await mkdir(join(folder, 'old'))
    await writeFile(join(folder, 'old', randomUUID()), 'x')
    await symlink(join(folder, orphan), join(folder, randomUUID()))
    allAreOld(cleanup)
    const before = await readdir(folder, { recursive: true })

    const { command, output } = await runCommand(['--delete', '--force', '--names'])

    command.assertExitCode(0)
    assert.include(output, 'left alone: 7 (files and folders)')
    for (const other of others) assert.notInclude(output, other)
    assert.sameMembers(
      await readdir(folder, { recursive: true }),
      before.filter((file) => file !== orphan)
    )
  })

  test('the age is that of the file in the store', async ({ assert }) => {
    const attach = await person()
    await known(attach)
    const [old, young] = await store(2)
    const ago = (ms: number) => new Date(Date.now() - ms)
    await utimes(join(attachmentsPath(), old), ago(DAY + 60_000), ago(DAY + 60_000))
    await utimes(join(attachmentsPath(), young), ago(DAY - 60_000), ago(DAY - 60_000))

    const report = await findOrphans()

    assert.deepEqual(
      report.orphans.map((file) => file.name),
      [old]
    )
    assert.equal(report.young.count, 1)
  })
})

test.group('Attachment orphans | a store that is not available', (group) => {
  useSetup(group)

  for (const [what, changes] of [
    ['is down', async () => ({ endpoint: `http://127.0.0.1:${await freePort()}` })],
    ['has no such bucket', async () => ({ bucket: 'meowth-test-no-such-bucket' })],
    ['refuses the key', async () => ({ secret: 'wrong-secret' })],
  ] as const) {
    test(`one that ${what} is an error, and no empty list`, async ({ assert, cleanup }) => {
      const attach = await person()
      await attach(randomUUID())
      useStore(cleanup, await changes())

      const { command, output } = await runCommand(['--delete', '--force'])

      command.assertExitCode(1)
      assert.include(output, 'The store is not available')
      assert.notInclude(output, 'missing')
      assert.notInclude(output, 'secret')
    })
  }

  test('a folder that cannot be read is one as well', async ({ assert, cleanup }) => {
    await mkdir(attachmentsPath(), { recursive: true })
    await chmod(attachmentsPath(), 0o000)
    cleanup(() => chmod(attachmentsPath(), 0o700))

    const { command, output } = await runCommand(['--delete'])

    command.assertExitCode(1)
    assert.include(output, 'The store is not available')
  })

  test('a folder that is not there yet is fine for a database without attachments', async () => {
    await rm(attachmentsPath(), { recursive: true, force: true })

    const { command } = await runCommand(['--delete'])

    command.assertExitCode(0)
  })
})

test.group('Attachment orphans | files that cannot be removed', (group) => {
  useFolder(group)
  useSetup(group)

  test('end it with an error', async ({ assert, cleanup }) => {
    const attach = await person()
    await known(attach)
    await store()
    allAreOld(cleanup)
    changeRules(cleanup, { batch: 1 })
    // Can be listed and read, but not changed
    await chmod(attachmentsPath(), 0o500)
    cleanup(() => chmod(attachmentsPath(), 0o700))

    const { command, output } = await runCommand(['--delete'])

    command.assertExitCode(1)
    assert.include(output, 'Removed 0 files')
    assert.include(output, 'Could not remove 1 file')
    const [{ n }] = await db.from('attachments').count('* as n')
    assert.equal(Number(n), 1)
  })
})
