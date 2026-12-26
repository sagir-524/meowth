import env from '#start/env'
import { test } from '@japa/runner'

test.group('Login page', () => {
  test('is served to guests', async ({ assert }) => {
    const response = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/login`, {
      redirect: 'manual',
    })

    assert.equal(response.status, 200)
  })
})
