import { test } from '@japa/runner'
import { baseUrl, browser } from '#tests/helpers/browser'

test.group('Health check', () => {
  test('answers without signing in and sets no cookie', async ({ assert }) => {
    const response = await browser()('/health')

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'ok' })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(response.headers.getSetCookie(), [])
  })

  test('ignores a "Remember me" cookie and a session cookie', async ({ assert }) => {
    const response = await fetch(`${baseUrl()}/health?from=docker`, {
      headers: { cookie: 'remember_web=anything; adonis-session=anything' },
    })

    assert.equal(response.status, 200)
    assert.deepEqual(response.headers.getSetCookie(), [])
  })

  test('answers HEAD, and leaves other methods to the router', async ({ assert }) => {
    const head = await fetch(`${baseUrl()}/health`, { method: 'HEAD' })
    assert.equal(head.status, 200)

    const post = await fetch(`${baseUrl()}/health`, { method: 'POST', redirect: 'manual' })
    assert.notEqual(post.status, 200)
  })
})
