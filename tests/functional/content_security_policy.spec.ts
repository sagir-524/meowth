import { test } from '@japa/runner'
import { baseUrl, browser } from '#tests/helpers/browser'

/** The policy of a page that loads nothing from elsewhere. "NONCE" is per answer */
const POLICY = [
  "default-src 'self'",
  "script-src 'self' 'nonce-NONCE'",
  "script-src-attr 'none'",
  "style-src 'self' 'nonce-NONCE'",
  "style-src-attr 'none'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join(';')

async function get(path: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl()}${path}`, { redirect: 'manual', headers })
  const policy = response.headers.get('content-security-policy') ?? ''

  return {
    status: response.status,
    policy,
    nonce: policy.match(/'nonce-([\w-]+)'/)?.[1] ?? '',
    body: await response.text(),
  }
}

/** Opening tags that the policy refuses without a nonce. A JSON block never runs */
function tags(html: string) {
  return (html.match(/<(script|style)\b[^>]*>/g) ?? []).filter(
    (tag) => !tag.includes('type="application/json"')
  )
}

test.group('Content-Security-Policy', () => {
  // The tests do not run as NODE_ENV=development, so this is what production sends
  test('is strict on a page, with nothing of the development additions', async ({ assert }) => {
    const page = await get('/login')

    assert.equal(page.status, 200)
    assert.isAtLeast(page.nonce.length, 16)
    assert.equal(page.policy.replaceAll(page.nonce, 'NONCE'), POLICY)
  })

  test('gives every script tag of a page the nonce of its header', async ({ assert }) => {
    const page = await get('/login')
    const scripts = tags(page.body)

    // The theme script, Vite's client and the app
    assert.isAtLeast(scripts.length, 3)
    for (const tag of scripts) assert.include(tag, `nonce="${page.nonce}"`)
    assert.include(page.body, `<meta property="csp-nonce" nonce="${page.nonce}"`)
  })

  test('has a new nonce in each answer', async ({ assert }) => {
    const pages = await Promise.all([1, 2, 3].map(() => get('/login')))
    const nonces = pages.map((page) => page.nonce)

    assert.lengthOf(new Set(nonces), 3)
  })

  test('is sent with {$self}')
    .with(['/', '/dashboard', '/favicon.svg', '/sw.js', '/nothing-here'])
    .run(async ({ assert }, path) => {
      const answer = await get(path)

      assert.equal(answer.policy.replaceAll(answer.nonce, 'NONCE'), POLICY)
    })

  test('is sent with a JSON answer and a refused form', async ({ assert }) => {
    const json = await get('/dashboard', { accept: 'application/json' })
    assert.include(json.policy, "default-src 'self'")

    const refused = await browser()('/login', { method: 'POST', redirect: 'manual' })
    assert.include(refused.headers.get('content-security-policy'), "default-src 'self'")
  })

  test('lets the error page of an unknown address run its own tags', async ({ assert }) => {
    const page = await get('/nothing-here', { accept: 'text/html' })

    assert.equal(page.status, 404)
    for (const tag of tags(page.body)) assert.include(tag, `nonce="${page.nonce}"`)
  })
})
