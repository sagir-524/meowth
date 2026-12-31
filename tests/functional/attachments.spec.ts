import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { today } from '#utils/dates'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { baseUrl, browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createAccount, createCategory, createPerson } from '#tests/helpers/ledger'
import { fakes, samples } from '#tests/helpers/files'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const MB = 1024 * 1024

type Upload = { name: string; content: Buffer }
type Listed = { id: number; name: string; type: string; size: number }

const pdf: Upload = { name: 'bill.pdf', content: Buffer.from('%PDF-1.4\n%%EOF\n') }
const png: Upload = { name: 'photo.png', content: samples[1].content }
const many = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ ...pdf, name: `${index + 1}.pdf` }))
const sized = (name: string, size: number): Upload => {
  const content = Buffer.alloc(size)
  content.write('%PDF-')
  return { name, content }
}

const stored = () => readdir(attachmentsPath()).catch(() => [] as string[])
async function temporary() {
  const names = await readdir(tmpdir())
  return names.filter((name) => name.startsWith(`meowth-upload-${process.pid}-`))
}

function multipart(fields: Record<string, string>, files: Upload[], removeIds: number[] = []) {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.append(name, value)
  removeIds.forEach((id, index) => body.append(`removeAttachmentIds[${index}]`, String(id)))
  files.forEach(({ name, content }, index) => {
    // The browser's type is deliberately unhelpful
    body.append(`attachments[${index}]`, new File([new Uint8Array(content)], name))
  })
  return body
}

async function setup() {
  const person = await createPerson()
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  const account = await createAccount()
  const category = await createCategory()
  const fields: Record<string, string> = {
    type: 'expense',
    amount: '50',
    date: today(),
    note: 'Keep me',
    fromAccountId: String(account.id),
    categoryId: String(category.id),
  }

  const page = () => inertiaPage(visit, '/transactions')
  async function errors() {
    const { props } = await page()
    return props.errors
  }
  async function listed() {
    const { props } = await page()
    return (props.entries as { id: number; attachments: Listed[] }[])[0]
  }
  async function status(id: number) {
    const response = await visit(`/attachments/${id}`)
    return response.status
  }
  const add = (files: Upload[]) => visit('/transactions', multipart(fields, files))
  const edit = (id: number, files: Upload[], removeIds: number[] = []) =>
    visit(`/transactions/${id}`, multipart(fields, files, removeIds), 'PUT', '/transactions')

  /** An entry with these files */
  async function entry(files: Upload[]) {
    await add(files)
    return listed()
  }

  return { visit, person, fields, errors, listed, status, add, edit, entry }
}

const download = (visit: Browser, id: number) => visit(`/attachments/${id}`)

async function attachmentError({ errors }: { errors: () => Promise<Record<string, string>> }) {
  const all = await errors()
  return all.attachments
}

test.group('Attachments', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => () => rm(attachmentsPath(), { recursive: true, force: true }))

  test('stores every allowed type under a random name', async ({ assert }) => {
    const home = await setup()

    for (const sample of [samples.slice(0, 7), samples.slice(7)]) await home.add(sample)

    const rows = await Attachment.query().orderBy('id')
    assert.deepEqual(
      rows.map((row) => [row.originalName, row.mimeType, row.size]),
      samples.map((sample) => [sample.name, sample.type, sample.content.length])
    )
    assert.sameMembers(
      await stored(),
      rows.map((row) => row.storagePath)
    )
    for (const row of rows) assert.match(row.storagePath, /^[0-9a-f-]{36}$/)
    assert.equal(rows[0].uploadedBy, home.person.id)
    assert.isEmpty(await temporary())
  })

  test('refuses {case} and keeps nothing')
    .with(fakes)
    .run(async ({ assert }, { name, content }) => {
      const home = await setup()

      await home.add([pdf, { name, content }])

      assert.equal(
        await attachmentError(home),
        `"${name}" cannot be attached. Use a photo, PDF, Word, Excel or PowerPoint file`
      )
      assert.lengthOf(await Transaction.all(), 0)
      assert.isEmpty(await stored())
      assert.isEmpty(await temporary())
    })

  test('refuses {case}')
    .with([
      {
        case: 'an empty file',
        files: () => [sized('e.pdf', 5), { ...pdf, content: Buffer.alloc(0) }],
        error: '"bill.pdf" is empty',
      },
      {
        case: 'a file over 10 MB',
        files: () => [sized('big.pdf', 10 * MB + 1)],
        error: '"big.pdf" is larger than 10 MB',
      },
      {
        case: '11 files',
        files: () => many(11),
        error: '"11.pdf" is one file too many. An entry can have up to 10',
      },
      {
        case: 'more than the request may hold',
        files: () => Array.from({ length: 11 }, (_, i) => sized(`${i}.pdf`, 10 * MB)),
        error: '"10.pdf" is one file too many. An entry can have up to 10',
      },
      {
        case: 'one huge file',
        files: () => [sized('huge.pdf', 105 * MB)],
        error: '"huge.pdf" is larger than 10 MB',
      },
    ])
    .run(async ({ assert }, { files, error }) => {
      const home = await setup()

      const response = await home.add(files())

      assert.equal(response.status, 302)
      assert.equal(await attachmentError(home), error)
      assert.lengthOf(await Transaction.all(), 0)
      assert.isEmpty(await stored())
      assert.isEmpty(await temporary())
    })

  test('takes 10 files of 10 MB', async ({ assert }) => {
    const home = await setup()

    await home.add(Array.from({ length: 10 }, (_, i) => sized(`${i}.pdf`, 10 * MB)))

    assert.deepEqual(await home.errors(), {})
    assert.lengthOf(await stored(), 10)
  }).timeout(30_000)

  test('adds and removes files while editing', async ({ assert }) => {
    const home = await setup()
    const before = await home.entry([pdf, png])

    await home.edit(before.id, [{ ...pdf, name: 'new.pdf' }], [before.attachments[0].id])

    const after = await home.listed()
    assert.deepEqual(
      after.attachments.map((file) => file.name),
      ['photo.png', 'new.pdf']
    )
    assert.lengthOf(await stored(), 2)
    assert.equal(await home.status(before.attachments[0].id), 404)
  })

  test('removes files with a JSON body, and counts them as room', async ({ assert }) => {
    const home = await setup()
    const before = await home.entry(many(10))

    await home.edit(before.id, [png])
    assert.equal(
      await attachmentError(home),
      '"photo.png" is one file too many. An entry can have up to 10'
    )
    assert.lengthOf(await stored(), 10)

    await home.edit(before.id, [png], [before.attachments[0].id])
    const after = await home.listed()
    assert.lengthOf(after.attachments, 10)

    const response = await fetch(`${baseUrl()}/transactions/${before.id}`, {
      method: 'PUT',
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        'cookie': [...home.visit.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        'x-xsrf-token': decodeURIComponent(home.visit.cookies.get('XSRF-TOKEN')!),
        'x-household-id': String(home.visit.page.householdId),
      },
      body: JSON.stringify({ ...home.fields, removeAttachmentIds: [before.attachments[1].id] }),
    })

    assert.equal(response.status, 302)
    assert.lengthOf(await Attachment.all(), 9)
    assert.lengthOf(await stored(), 9)
  })

  test('cannot remove the attachment of another entry', async ({ assert }) => {
    const home = await setup()
    const other = await home.entry([pdf])
    await home.add([])
    const { id: mine } = await Transaction.query().orderBy('id', 'desc').firstOrFail()

    await home.edit(mine, [png], [other.attachments[0].id])

    assert.equal(await attachmentError(home), 'That file is not attached to this entry')
    assert.lengthOf(await Attachment.all(), 1)
    assert.lengthOf(await stored(), 1)
  })

  test('leaves no files when the ledger refuses the entry', async ({ assert }) => {
    const home = await setup()
    home.fields.categoryId = '999999'

    await home.add([pdf, png])

    assert.property(await home.errors(), 'categoryId')
    assert.lengthOf(await Transaction.all(), 0)
    assert.isEmpty(await stored())
    assert.isEmpty(await temporary())
  })

  test('cleans up when a field is invalid', async ({ assert }) => {
    const home = await setup()
    home.fields.amount = 'ten'

    await home.add([pdf])

    assert.property(await home.errors(), 'amount')
    assert.isEmpty(await stored())
    assert.isEmpty(await temporary())
  })

  test('removes the files of a deleted entry', async ({ assert }) => {
    const home = await setup()
    const entry = await home.entry([pdf, png])

    await home.visit(`/transactions/${entry.id}`, {}, 'DELETE', '/transactions')

    assert.lengthOf(await Attachment.all(), 0)
    assert.isEmpty(await stored())
  })

  test('deletes an entry even when a file cannot be removed', async ({ assert }) => {
    const home = await setup()
    const entry = await home.entry([pdf])
    const [name] = await stored()
    // A folder in its place cannot be unlinked
    await rm(join(attachmentsPath(), name))
    await mkdir(join(attachmentsPath(), name))

    await home.visit(`/transactions/${entry.id}`, {}, 'DELETE', '/transactions')

    assert.lengthOf(await Transaction.all(), 0)
  })

  test('serves {name} with safe headers')
    .with([
      { name: 'ছবি.png', sample: 1, kind: 'inline' },
      { name: 'বিল "মার্চ"; (1).pdf', sample: 6, kind: 'inline' },
      { name: "it's.docx", sample: 7, kind: 'attachment' },
    ])
    .run(async ({ assert }, { name, sample, kind }) => {
      const home = await setup()
      const { content, type } = samples[sample]
      const entry = await home.entry([{ name, content }])
      assert.equal(entry.attachments[0].name, name)

      const response = await download(home.visit, entry.attachments[0].id)

      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), type)
      assert.equal(response.headers.get('content-length'), String(content.length))
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      const policy = response.headers.get('content-security-policy')!
      // Its own policy and no second one, which fetch would join to it with a comma
      assert.equal(
        policy,
        "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"
      )
      const disposition = response.headers.get('content-disposition')!
      assert.isTrue(disposition.startsWith(`${kind}; filename="`))
      assert.equal(decodeURIComponent(disposition.split("filename*=UTF-8''")[1]), name)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), content)
    })

  test('answers 404 for an unknown id or a missing file', async ({ assert }) => {
    const home = await setup()
    const entry = await home.entry([pdf])

    for (const id of [999999, 99999999999]) {
      assert.equal(await home.status(id), 404)
    }
    await rm(attachmentsPath(), { recursive: true })
    assert.equal(await home.status(entry.attachments[0].id), 404)
  })

  test('cannot be opened after signing out', async ({ assert }) => {
    const home = await setup()
    const entry = await home.entry([pdf])
    const session = new Map(home.visit.cookies)

    await home.visit('/logout', {}, 'POST', '/transactions')
    for (const cookies of [home.visit.cookies, session]) {
      const visit = browser()
      for (const [name, value] of cookies) visit.cookies.set(name, value)
      const response = await download(visit, entry.attachments[0].id)

      assert.equal(response.status, 302)
      assert.equal(response.headers.get('location'), '/login')
    }
  })

  test('takes nothing from someone signed out, sent to {path}')
    .with([{ path: '/transactions' }, { path: '/login' }])
    .run(async ({ assert }, { path }) => {
      const home = await setup()
      const visit = browser()
      await visit('/login')

      const response = await visit(path, multipart(home.fields, [sized('big.pdf', 9 * MB)]))

      assert.equal(response.status, 302)
      assert.lengthOf(await Transaction.all(), 0)
      assert.isEmpty(await stored())
      assert.isEmpty(await temporary())
    })

  test('refuses an upload without the CSRF token', async ({ assert }) => {
    const home = await setup()
    home.visit.cookies.delete('XSRF-TOKEN')

    await home.add([pdf])

    assert.lengthOf(await Transaction.all(), 0)
    assert.isEmpty(await stored())
  })
})
