import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { attachmentMessages } from '#services/attachments/attachment_rules'
import { today } from '#utils/dates'
import { freePort, proxyTo, startServer, until } from '#tests/helpers/app_process'
import { baseUrl, browser, inertiaPage, readPage } from '#tests/helpers/browser'
import { createOtherHousehold, createPerson } from '#tests/helpers/households'
import { createAccount, createCategory } from '#tests/helpers/ledger'
import {
  errorLines,
  limitStore,
  storedInBucket,
  useBucket,
  useStore,
} from '#tests/helpers/s3_store'
import { get, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import type User from '#models/user'

/** The routes that touch attached files, with the files in SeaweedFS and with that down */

const MB = 1024 * 1024
const pdf = (size = 20) => {
  const content = Buffer.alloc(size, 'x')
  content.write('%PDF-1.4')
  return content
}

async function signedIn(user: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: user.email, password: 'password' })
  return visit
}

async function setup() {
  const person = await createPerson()
  const visit = await signedIn(person)
  const account = await createAccount({ userId: person.id })
  const category = await createCategory()
  const fields: Record<string, string> = {
    type: 'expense',
    amount: '50',
    date: today(),
    note: 'Keep me',
    fromAccountId: String(account.id),
    categoryId: String(category.id),
  }

  function add(...files: Buffer[]) {
    if (!files.length) return visit('/transactions', fields)
    const body = new FormData()
    for (const [name, value] of Object.entries(fields)) body.append(name, value)
    files.forEach((content, index) => {
      body.append(`attachments[${index}]`, new File([new Uint8Array(content)], 'বিল.pdf'))
    })
    return visit('/transactions', body)
  }
  async function errors() {
    const { props } = await inertiaPage(visit, '/transactions')
    return props.errors
  }

  return { visit, add, errors, fields }
}

test.group('Attachments in a bucket', (group) => {
  useBucket(group)
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  const down = async (cleanup: Parameters<typeof useStore>[0]) =>
    useStore(cleanup, { endpoint: `http://127.0.0.1:${await freePort()}` })

  test('are sent with the same safe headers', async ({ assert }) => {
    const home = await setup()
    const content = pdf(3 * MB)
    await home.add(content)
    const file = await Attachment.firstOrFail()
    assert.deepEqual(await storedInBucket(), [file.storagePath])

    const response = await home.visit(`/attachments/${file.id}`)

    assert.equal(response.status, 200)
    const headers = Object.fromEntries(response.headers)
    assert.containsSubset(headers, {
      'content-type': 'application/pdf',
      'content-length': String(content.length),
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
      'content-security-policy':
        "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'content-disposition': `inline; filename="___.pdf"; filename*=UTF-8''${encodeURIComponent('বিল')}.pdf`,
    })
    // Nothing of the store's own
    assert.isEmpty(Object.keys(headers).filter((name) => /^x-amz|^etag|last-modified/.test(name)))
    assert.isTrue(Buffer.from(await response.arrayBuffer()).equals(content))
  })

  test('are gone with their entry, and one that is missing is a 404', async ({ assert }) => {
    const home = await setup()
    await home.add(pdf(), pdf())
    const [first] = await Attachment.query().orderBy('id')
    await first.merge({ storagePath: 'no-such-file' }).save()

    const response = await home.visit(`/attachments/${first.id}`)
    assert.equal(response.status, 404)

    const entry = await Transaction.firstOrFail()
    await home.visit(`/transactions/${entry.id}`, {}, 'DELETE', '/transactions')
    // The one that no row knows any more
    assert.lengthOf(await storedInBucket(), 1)
    assert.isEmpty(await Attachment.all())
  })

  test('a store that is down is a 503 for who may open the file, and a 404 for others', async ({
    assert,
    cleanup,
  }) => {
    const home = await setup()
    await home.add(pdf())
    const { id } = await Attachment.firstOrFail()
    const { owner } = await createOtherHousehold()
    const stranger = await signedIn(owner)
    const lines = errorLines(cleanup)
    await down(cleanup)

    const response = await home.visit(`/attachments/${id}`)
    const text = await response.text()
    assert.equal(response.status, 503)
    assert.equal(readPage(text)?.component, 'errors/file_unavailable')
    assert.isNull(response.headers.get('content-disposition'))
    assert.notMatch(text, /ECONNREFUSED|127\.0\.0\.1:|meowth-test/)
    assert.lengthOf(lines, 1)

    const json = await home.visit(`/attachments/${id}`, undefined, 'GET', undefined, {
      accept: 'application/json',
    })
    assert.equal(json.status, 503)
    assert.deepEqual(Object.keys((await json.json()) as object), ['message'])

    for (const path of [`/attachments/${id}`, '/attachments/999999']) {
      const refused = await stranger(path)
      assert.equal(refused.status, 404)
    }
    const unknown = await home.visit('/attachments/999999')
    assert.equal(unknown.status, 404)
  })

  test('with the store down, only files cannot be saved', async ({ assert, cleanup }) => {
    const home = await setup()
    await home.add(pdf())
    const kept = await Attachment.firstOrFail()
    const lines = errorLines(cleanup)
    await down(cleanup)

    const refused = await home.add(pdf())
    assert.equal(refused.status, 302)
    assert.deepEqual(await home.errors(), { attachments: attachmentMessages.unavailable })
    assert.lengthOf(await Transaction.all(), 1)

    await home.add()
    assert.deepEqual(await home.errors(), {})
    assert.lengthOf(await Transaction.all(), 2)

    lines.length = 0
    const path = `/transactions/${kept.transactionId}`
    await home.visit(path, {}, 'DELETE', '/transactions')
    assert.lengthOf(await Transaction.all(), 1)
    assert.lengthOf(lines, 1)
    assert.include(lines[0], kept.storagePath)
    const health = await fetch(`${baseUrl()}/health`)
    assert.equal(health.status, 200)
  })

  /** An answer that is read piece by piece */
  async function openSlowly(cookies: Map<string, string>, id: number) {
    const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    const request = get(`${baseUrl()}/attachments/${id}`, { headers: { cookie }, agent: false })
    const [response] = (await once(request, 'response')) as [IncomingMessage]
    return { request, response }
  }

  test('a file that stops half way is cut off, not taken for whole', async ({
    assert,
    cleanup,
  }) => {
    limitStore(cleanup, { stall: 400 })
    errorLines(cleanup)
    const home = await setup()
    await home.add(pdf(8 * MB))
    const { id } = await Attachment.firstOrFail()
    const proxy = await proxyTo('127.0.0.1', 8333, cleanup)
    useStore(cleanup, { endpoint: `http://127.0.0.1:${proxy.port}` })
    proxy.stopAnswers(3 * MB)

    const { response } = await openSlowly(home.visit.cookies, id)
    const error = await response.toArray().catch((thrown) => thrown)

    assert.equal(response.statusCode, 200)
    assert.equal(error.code, 'ECONNRESET')
  })

  test('a browser that goes away leaves no connection at the store', async ({
    assert,
    cleanup,
  }) => {
    const home = await setup()
    await home.add(pdf(10 * MB))
    const { id } = await Attachment.firstOrFail()
    const proxy = await proxyTo('127.0.0.1', 8333, cleanup)
    useStore(cleanup, { endpoint: `http://127.0.0.1:${proxy.port}` })
    proxy.stopAnswers(4 * MB)

    const { request, response } = await openSlowly(home.visit.cookies, id)
    response.on('error', () => {})
    await once(response, 'data')
    assert.isAbove(proxy.connections(), 0)
    request.destroy()

    // Long before the store counts as stalled
    await until('the connection to close', () => proxy.connections() === 0, 3000)
  })
})

test.group('Attachments in a bucket | the whole app', () => {
  test('starts and answers with the store down, and stops at once', async ({ assert, cleanup }) => {
    const server = await startServer(
      { DRIVE_DISK: 's3', S3_ENDPOINT: `http://127.0.0.1:${await freePort()}` },
      cleanup
    )

    const page = await fetch(`${server.url}/`, { redirect: 'manual' })
    assert.equal(page.status, 302)

    server.signal('SIGTERM')
    assert.equal(await server.ended(), 0)
    assert.notInclude(server.output, 'meowth-secret')
    assert.notMatch(server.output, /"level":(50|60)/)
  })
})
