import env from '#start/env'
import User from '#models/user'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'

const baseUrl = () => `http://${env.get('HOST')}:${env.get('PORT')}`

/**
 * A minimal cookie jar around "fetch", which does not keep cookies by itself.
 */
function browser() {
  const cookies = new Map<string, string>()

  return async function visit(path: string, body?: Record<string, string>) {
    const headers: Record<string, string> = {
      cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
    }
    if (body) {
      headers['content-type'] = 'application/json'
      headers['x-xsrf-token'] = decodeURIComponent(cookies.get('XSRF-TOKEN') ?? '')
    }

    const response = await fetch(`${baseUrl()}${path}`, {
      method: body ? 'POST' : 'GET',
      redirect: 'manual',
      headers,
      body: body ? JSON.stringify(body) : undefined,
    })

    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';')
      const separator = pair.indexOf('=')
      cookies.set(pair.slice(0, separator), pair.slice(separator + 1))
    }

    return response
  }
}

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
    const user = await User.create({ fullName: 'Redirect Test', ...credentials })
    cleanup(async () => {
      await user.delete()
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
