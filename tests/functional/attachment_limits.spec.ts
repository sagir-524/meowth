import Attachment from '#models/attachment'
import Transaction from '#models/transaction'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { MAX_HOUSEHOLD_STORAGE, attachmentMessages } from '#services/attachments/attachment_rules'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { today } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { browser, inertiaPage, readPage } from '#tests/helpers/browser'
import { createPerson, memberFor } from '#tests/helpers/households'
import { createAccount, createCategory } from '#tests/helpers/ledger'
import { randomUUID } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import type User from '#models/user'

const HOUR = { requests: 60, duration: '1 hour' }
const DAY = { requests: 300, duration: '1 day' }

const stored = () => readdir(attachmentsPath()).catch(() => [] as string[])

async function signedIn({ email }: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password' })
  return visit
}

async function setup() {
  const person = await createPerson()
  const account = await createAccount({ userId: person.id })
  const category = await createCategory()
  const fields: Record<string, string> = {
    type: 'expense',
    amount: '50',
    date: today(),
    fromAccountId: String(account.id),
    categoryId: String(category.id),
  }
  const visit = await signedIn(person)

  function upload(path = '/transactions', method = 'POST') {
    const body = new FormData()
    for (const [name, value] of Object.entries(fields)) body.append(name, value)
    body.append('attachments[0]', new File(['%PDF-1.4'], 'a.pdf'))
    return visit(path, body, method, '/transactions')
  }
  async function errors() {
    const { props } = await inertiaPage(visit, '/transactions')
    return props.errors
  }

  /** An entry with a file of this size, of which only the row is there */
  async function fill(size: number) {
    const entry = await createEntry(
      {
        type: 'expense',
        amount: 100,
        date: today(),
        note: null,
        fromAccountId: account.id,
        categoryId: category.id,
      },
      memberFor(person)
    )
    await Attachment.create({
      transactionId: entry.id,
      originalName: 'old.pdf',
      mimeType: 'application/pdf',
      size,
      storagePath: randomUUID(),
      uploadedBy: person.id,
    })
    return entry
  }

  return { person, visit, fields, upload, errors, fill }
}

test.group('Attachment limits', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => async () => {
    await limiter.clear(['memory'])
    await rm(attachmentsPath(), { recursive: true, force: true })
  })

  test('a full household refuses a file next to its field', async ({ assert }) => {
    const home = await setup()
    const entry = await home.fill(MAX_HOUSEHOLD_STORAGE)

    await home.upload()
    assert.deepEqual(await home.errors(), { attachments: attachmentMessages.householdFull })

    await home.upload(`/transactions/${entry.id}`, 'PUT')
    assert.deepEqual(await home.errors(), { attachments: attachmentMessages.householdFull })
    const [only, ...others] = await Transaction.all()
    assert.isEmpty(others)
    assert.equal(only.amount, 100)
    assert.isEmpty(await stored())
  })

  test('a person can send files {requests} times in {duration}')
    .with([HOUR, DAY])
    .run(async ({ assert }, limit) => {
      const home = await setup()
      const key = `${limit === HOUR ? 'upload_hour' : 'upload_day'}:${home.person.id}`
      for (let sent = 1; sent < limit.requests; sent++) await limiter.use(limit).increment(key)

      await home.upload()
      assert.deepEqual(await home.errors(), {})
      assert.lengthOf(await Transaction.all(), 1)

      await home.upload()
      const { attachments } = await home.errors()
      assert.match(
        attachments,
        /^You sent files too many times, try again in \d+ (minute|hour)s?\./
      )
      assert.lengthOf(await Transaction.all(), 1)
      assert.lengthOf(await stored(), 1)

      // Without files it still saves, and others are not held up
      await home.visit('/transactions', home.fields)
      assert.deepEqual(await home.errors(), {})
      assert.lengthOf(await Transaction.all(), 2)
    })

  test('entries without files are not counted', async ({ assert }) => {
    const home = await setup()

    await home.visit('/transactions', home.fields)
    assert.isNull(await limiter.use(HOUR).get(`upload_hour:${home.person.id}`))

    await home.upload()
    const counted = await limiter.use(HOUR).get(`upload_hour:${home.person.id}`)
    assert.equal(counted?.consumed, 1)
  })

  test('the owner sees a rounded share, and others see nothing', async ({ assert }) => {
    const home = await setup()
    const size = 209_971_523
    await home.fill(size)
    const member = await signedIn(await createPerson())

    async function page(visit: typeof member) {
      const response = await visit('/household')
      return response.text()
    }
    const forOwner = await page(home.visit)
    assert.equal(readPage(forOwner)!.props.storageShare, 40)
    assert.notInclude(forOwner, String(size))

    const forMember = await page(member)
    const names = Object.keys(readPage(forMember)!.props)
    assert.include(names, 'members')
    assert.isEmpty(names.filter((name) => /stor|share|file|attach/i.test(name)))
    assert.notInclude(forMember, String(size))
  })
})
