import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { test } from '@japa/runner'
import { addPushKeys, PushKeyFileError } from '#services/alerts/push_key_file'

async function envFile(contents: string, cleanup: (callback: () => Promise<void>) => void) {
  const folder = await mkdtemp(join(tmpdir(), 'meowth-push-keys-'))
  cleanup(() => rm(folder, { recursive: true }))
  const path = join(folder, '.env')
  await writeFile(path, contents)

  return { path, read: () => readFile(path, 'utf8') }
}

const email = async () => 'someone@example.com'

test.group('Web push keys in .env', () => {
  test('fills in what is missing and leaves the rest', async ({ assert, cleanup }) => {
    const file = await envFile('# Mine\nPORT=3333\nVAPID_PUBLIC_KEY=\n\nLAST=1\n', cleanup)

    const added = await addPushKeys(file.path, email)

    assert.sameMembers(added, ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'])
    const contents = await file.read()
    assert.match(
      contents,
      /^# Mine\nPORT=3333\nVAPID_PUBLIC_KEY=[\w-]{87}\n\nLAST=1\nVAPID_SUBJECT=mailto:someone@example\.com\nVAPID_PRIVATE_KEY=[\w-]{43}\n$/
    )
  })

  test('never replaces a key', async ({ assert, cleanup }) => {
    const file = await envFile('PORT=3333\n', cleanup)
    await addPushKeys(file.path, email)
    const before = await file.read()

    assert.deepEqual(await addPushKeys(file.path, email), [])
    assert.equal(await file.read(), before)

    // Only the contact is missing
    await writeFile(file.path, before.replace(/VAPID_SUBJECT=.*\n/, ''))
    assert.deepEqual(await addPushKeys(file.path, async () => 'https://example.com'), [
      'VAPID_SUBJECT',
    ])
    assert.deepEqual(
      { ...parseEnv(await file.read()) },
      { ...parseEnv(before), VAPID_SUBJECT: 'https://example.com' }
    )
  })

  test('refuses half a pair and a bad contact', async ({ assert, cleanup }) => {
    const half = await envFile('VAPID_PRIVATE_KEY=something\n', cleanup)
    const none = await envFile('PORT=3333\n', cleanup)

    for (const attempt of [
      () => addPushKeys(half.path, email),
      () => addPushKeys(none.path, async () => 'nobody'),
      () => addPushKeys(join(none.path, 'missing'), email),
    ]) {
      await assert.rejects(attempt, PushKeyFileError)
    }
    assert.equal(await half.read(), 'VAPID_PRIVATE_KEY=something\n')
    assert.equal(await none.read(), 'PORT=3333\n')
  })
})
