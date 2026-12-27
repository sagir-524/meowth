import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import { browser } from '#tests/helpers/browser'
import { createPerson, removePeople } from '#tests/helpers/households'

function assertRedirect(assert: Assert, response: Response, to: string) {
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), to)
}

test.group('Redirects', () => {
  test('sends a guest from / to the login page', async ({ assert }) => {
    assertRedirect(assert, await browser()('/'), '/login')
  })

  test('sends a guest from the dashboard to the login page', async ({ assert }) => {
    assertRedirect(assert, await browser()('/dashboard'), '/login')
  })

  test('sends a signed-in user from / to the dashboard', async ({ assert, cleanup }) => {
    const credentials = { email: 'redirects@example.com', password: 'secret-password' }
    const user = await createPerson({ fullName: 'Redirect Test', ...credentials })
    cleanup(async () => {
      await removePeople(user.id)
    })

    const visit = browser()
    await visit('/login')
    assertRedirect(assert, await visit('/login', credentials), '/dashboard')

    assertRedirect(assert, await visit('/'), '/dashboard')
    assertRedirect(assert, await visit('/login'), '/dashboard')
    const dashboard = await visit('/dashboard')
    assert.equal(dashboard.status, 200)
  })
})
