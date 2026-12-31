import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import testUtils from '@adonisjs/core/services/test_utils'
import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import { today } from '#utils/dates'
import { attachmentMessages, MAX_HOUSEHOLD_STORAGE } from '#services/attachments/attachment_rules'
import {
  attachmentsPath,
  saveWithAttachments,
  storageShare,
} from '#services/attachments/attachment_service'
import { joinHousehold } from '#services/households/household_service'
import { parseFileSize } from '#utils/file_size'
import {
  createEntry,
  deleteEntry,
  updateEntry,
  type EntryInput,
} from '#services/ledger/ledger_service'
import { createAccount, createCategory } from '#tests/helpers/ledger'
import {
  createOtherHousehold,
  createPerson,
  leave,
  memberFor,
  removePeople,
} from '#tests/helpers/households'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type User from '#models/user'
import type { Member } from '#services/households/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import AttachmentException from '#exceptions/attachment_exception'

const CONTENT = '%PDF-1.4'
const SIZE = CONTENT.length
const FULL = MAX_HOUSEHOLD_STORAGE

type Group = Parameters<Parameters<typeof test.group>[1]>[0]

/** One small file to add, with real content */
function useFile(group: Group) {
  const file = { tmpPath: '', name: 'new.pdf', size: SIZE }
  group.setup(async () => {
    const folder = await mkdtemp(join(tmpdir(), 'meowth-test-source-'))
    file.tmpPath = join(folder, 'new.pdf')
    await writeFile(file.tmpPath, CONTENT)
    return () => rm(folder, { recursive: true, force: true })
  })
  group.each.setup(() => () => rm(attachmentsPath(), { recursive: true, force: true }))
  return file
}

/** Someone with an account, and what an entry of theirs needs */
async function spender(person: User) {
  const member = memberFor(person)
  const account = await createAccount({ userId: person.id })
  const { id: categoryId } = await createCategory({ householdId: member.householdId })
  const input: EntryInput = {
    type: 'expense',
    amount: 100,
    date: today(),
    note: null,
    fromAccountId: account.id,
    categoryId,
  }
  return { member, account, input }
}

/** An entry with a file of this size, of which only the row is there */
async function fill({ member, input }: { member: Member; input: EntryInput }, size: number) {
  const entry = await createEntry(input, member)
  const file = await Attachment.create({
    transactionId: entry.id,
    originalName: 'old.pdf',
    mimeType: 'application/pdf',
    size,
    storagePath: randomUUID(),
    uploadedBy: member.id,
  })
  return { entry, file }
}

const stored = () => readdir(attachmentsPath()).catch(() => [] as string[])

const inMegabytes = (bytes: number) => `${bytes / 1024 ** 2}mb`

function limitApp(bytes: number) {
  const before = env.get('ATTACHMENTS_TOTAL_LIMIT')
  env.set('ATTACHMENTS_TOTAL_LIMIT', inMegabytes(bytes))
  return () => env.set('ATTACHMENTS_TOTAL_LIMIT', before)
}

test.group('Attachment storage', (group) => {
  const file = useFile(group)
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  const add = ({ member, input }: Awaited<ReturnType<typeof spender>>) =>
    saveWithAttachments(
      (client) => createEntry(input, member, { client }),
      { add: [file], removeIds: [] },
      member
    )

  test('takes files up to exactly the limit of the household', async ({ assert }) => {
    const me = await spender(await createPerson())
    await fill(me, FULL - SIZE)

    await add(me)

    assert.lengthOf(await stored(), 1)
  })

  test('refuses one byte more, and leaves no file and no entry', async ({ assert }) => {
    const me = await spender(await createPerson())
    await fill(me, FULL - SIZE + 1)

    const error = await add(me).catch((thrown) => thrown)

    assert.instanceOf(error, AttachmentException)
    assert.equal(error.field, 'attachments')
    assert.equal(error.message, attachmentMessages.householdFull)
    assert.isEmpty(await stored())
    assert.lengthOf(await Transaction.all(), 1)
    assert.lengthOf(await Attachment.all(), 1)
  })

  test('replaces a file at the limit, but not with a larger one', async ({ assert }) => {
    const me = await spender(await createPerson())
    const { entry, file: old } = await fill(me, SIZE)
    const { file: rest } = await fill(me, FULL - SIZE)
    const replace = () =>
      saveWithAttachments(
        (client) => updateEntry(entry.id, { ...me.input, amount: 999 }, me.member, { client }),
        { add: [file], removeIds: [old.id] },
        me.member
      )

    // The same size as before, with one byte more elsewhere
    await rest.merge({ size: FULL - SIZE + 1 }).save()
    await assert.rejects(replace, attachmentMessages.householdFull)
    const unchanged = await Transaction.findOrFail(entry.id)
    assert.equal(unchanged.amount, 100)
    assert.isNotNull(await Attachment.find(old.id))
    assert.isEmpty(await stored())

    await rest.merge({ size: FULL - SIZE }).save()
    await replace()
    assert.isNull(await Attachment.find(old.id))
    assert.lengthOf(await stored(), 1)
  })

  test('has room again once {what} is deleted')
    .with([{ what: 'a file' }, { what: 'an entry' }])
    .run(async ({ assert }, { what }) => {
      const me = await spender(await createPerson())
      const { entry, file: old } = await fill(me, FULL)
      await assert.rejects(() => add(me), attachmentMessages.householdFull)

      if (what === 'an entry') await deleteEntry(entry.id, me.member)
      else {
        await saveWithAttachments(
          (client) => updateEntry(entry.id, me.input, me.member, { client }),
          { add: [], removeIds: [old.id] },
          me.member
        )
      }

      await add(me)
      assert.lengthOf(await stored(), 1)
    })

  test('saves entries without new files in a full household', async ({ assert }) => {
    const me = await spender(await createPerson())
    const { entry } = await fill(me, FULL + 1)

    await saveWithAttachments(
      (client) => updateEntry(entry.id, { ...me.input, amount: 999 }, me.member, { client }),
      { add: [], removeIds: [] },
      me.member
    )

    const saved = await Transaction.findOrFail(entry.id)
    assert.equal(saved.amount, 999)
  })

  test('counts each household by itself', async ({ assert }) => {
    const me = await spender(await createPerson())
    const { owner } = await createOtherHousehold()
    await fill(await spender(owner), FULL)

    await add(me)

    assert.lengthOf(await stored(), 1)
    assert.equal(await storageShare(me.member), 0)
    assert.equal(await storageShare(memberFor(owner)), 100)
  })

  test('does not count what nobody can change, as someone has left', async ({
    assert,
    cleanup,
  }) => {
    const me = await spender(await createPerson())
    const ben = await createPerson()
    const hers = await fill(await spender(ben), FULL)
    // On either side
    const { account } = await spender(ben)
    const input: EntryInput = {
      ...{ type: 'transfer', amount: 5, date: today(), note: null },
      ...{ fromAccountId: me.account.id, toAccountId: account.id },
    }
    const { file: moved } = await fill({ member: me.member, input }, FULL)
    await assert.rejects(() => add(me), attachmentMessages.householdFull)

    await leave(ben)
    assert.equal(await storageShare(me.member), 0)
    await add(me)
    assert.equal(await storageShare(me.member), 0)
    // The whole app still has them
    cleanup(limitApp(2 * FULL + SIZE))
    await assert.rejects(() => add(me), attachmentMessages.appFull)

    await joinHousehold(me.member.householdId, ben)
    assert.equal(await storageShare(me.member), 100)
    await assert.rejects(() => add(me), attachmentMessages.householdFull)
    // And can be removed again
    await deleteEntry(hers.entry.id, { ...me.member, id: ben.id })
    await deleteEntry(moved.transactionId, me.member)
    env.set('ATTACHMENTS_TOTAL_LIMIT', inMegabytes(3 * FULL))
    await add(me)
  })

  test('counts all households for the limit of the app', async ({ assert, cleanup }) => {
    const me = await spender(await createPerson())
    const { owner } = await createOtherHousehold()
    await fill(await spender(owner), 1000)
    cleanup(limitApp(1000 + SIZE - 1))

    await assert.rejects(() => add(me), attachmentMessages.appFull)
    assert.isEmpty(await stored())
    assert.lengthOf(await Transaction.all(), 1)

    env.set('ATTACHMENTS_TOTAL_LIMIT', inMegabytes(1000 + SIZE))
    await add(me)
    assert.lengthOf(await stored(), 1)
  })

  test('gives the owner a share in tens, and nobody else anything', async ({ assert }) => {
    const owner = await createPerson()
    const other = await createPerson()
    const { file: old } = await fill(await spender(owner), 0)

    for (const [share, shown] of [
      [0, 0],
      [0.04, 0],
      [0.38, 40],
      [0.44, 40],
      [1, 100],
      [1.2, 100],
    ]) {
      await old.merge({ size: Math.round(FULL * share) }).save()
      assert.equal(await storageShare(memberFor(owner)), shown)
      assert.isNull(await storageShare(memberFor(other)))
    }
  })
})

test.group('Attachment storage, uploads at the same time', (group) => {
  const file = useFile(group)

  /** Two uploads that both have written their entry before either may add up */
  async function together(
    holdLock: (client: TransactionClientContract) => Promise<unknown>,
    [first, second]: Awaited<ReturnType<typeof spender>>[]
  ) {
    const holder = await db.transaction()
    let waiting = 0
    let settled
    try {
      await holdLock(holder)
      settled = Promise.allSettled(
        [first, second].map(({ member, input }) =>
          saveWithAttachments(
            (client) => createEntry(input, member, { client }),
            { add: [file], removeIds: [] },
            member
          )
        )
      )
      for (let attempt = 0; attempt < 100 && waiting < 2; attempt++) {
        const { rows } = await db.rawQuery(
          `select 1 from pg_stat_activity
            where datname = current_database() and wait_event = 'advisory'`
        )
        waiting = rows.length
        if (waiting < 2) await new Promise((resolve) => setTimeout(resolve, 10))
      }
    } finally {
      await holder.rollback()
    }
    return { waiting, results: await settled }
  }

  /** Committed for real, as several connections are needed */
  async function leaveNothing(...people: Awaited<ReturnType<typeof spender>>[]) {
    for (const { member, account } of people) {
      await db.from('transactions').where('created_by', member.id).delete()
      await account.delete()
    }
    await removePeople(...people.map(({ member }) => member.id))
  }

  function refusals(results: PromiseSettledResult<unknown>[]) {
    return results.flatMap((one) => (one.status === 'rejected' ? [one.reason.message] : []))
  }

  test('cannot pass the limit of a household together', async ({ assert, cleanup }) => {
    const { owner, household } = await createOtherHousehold()
    const one = await spender(owner)
    const two = await spender(await createPerson({ household }))
    cleanup(() => leaveNothing(two, one))
    // Room for one more, not for two
    await fill(one, FULL - 2 * SIZE + 1)

    const { waiting, results } = await together(
      (client) =>
        client.rawQuery('select pg_advisory_xact_lock(hashtext(?), ?)', [
          'attachment_storage',
          household.id,
        ]),
      [one, two]
    )

    assert.equal(waiting, 2)
    assert.deepEqual(refusals(results), [attachmentMessages.householdFull])
    assert.lengthOf(await stored(), 1)
  })

  test('cannot pass the limit of the app from two households', async ({ assert, cleanup }) => {
    const first = await createOtherHousehold('One')
    const second = await createOtherHousehold('Two')
    const one = await spender(first.owner)
    const two = await spender(second.owner)
    cleanup(() => leaveNothing(two, one))
    cleanup(limitApp(2 * SIZE - 1))

    const { waiting, results } = await together(
      (client) =>
        client.rawQuery('select pg_advisory_xact_lock(hashtext(?))', ['attachment_storage']),
      [one, two]
    )

    assert.equal(waiting, 2)
    assert.deepEqual(refusals(results), [attachmentMessages.appFull])
    assert.lengthOf(await stored(), 1)
  })
})

test.group('File sizes in the environment', () => {
  test('reads a size with its unit, and nothing else', ({ assert }) => {
    assert.equal(parseFileSize('20gb'), 20 * 1024 ** 3)
    assert.equal(parseFileSize('1.5 GB'), 1.5 * 1024 ** 3)
    assert.equal(parseFileSize('500MB'), FULL)
    for (const text of ['', '20', '20 kb', '-1gb', 'gb', '20gb more', '1e3mb']) {
      assert.isNull(parseFileSize(text), text)
    }
  })
})
