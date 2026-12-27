import { test } from '@japa/runner'
import { baseUrl } from '#tests/helpers/browser'

async function requestId() {
  const response = await fetch(`${baseUrl()}/login`)
  return response.headers.get('x-request-id')
}

test.group('Request id', () => {
  test('every response carries its own id', async ({ assert }) => {
    const [first, second] = await Promise.all([requestId(), requestId()])

    assert.match(first!, /^[\da-f-]{36}$/)
    assert.match(second!, /^[\da-f-]{36}$/)
    assert.notEqual(first, second)
  })
})
