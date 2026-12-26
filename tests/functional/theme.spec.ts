import env from '#start/env'
import { test } from '@japa/runner'

async function loginPage(cookie?: string) {
  const response = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/login`, {
    redirect: 'manual',
    headers: cookie ? { cookie } : {},
  })

  return response.text()
}

function preferenceIn(html: string) {
  return html.match(/data-theme-preference="([^"]*)"/)?.[1]
}

test.group('Theme preference', () => {
  test('is system without a cookie', async ({ assert }) => {
    assert.equal(preferenceIn(await loginPage()), 'system')
  })

  test('takes "{$self}" from the cookie')
    .with(['light', 'dark', 'system'] as const)
    .run(async ({ assert }, theme) => {
      const html = await loginPage(`app_theme=${theme}`)

      assert.equal(preferenceIn(html), theme)
      assert.equal(/<html[^>]*class="dark"/.test(html), theme === 'dark')
    })

  test('ignores an unknown cookie value and never prints it', async ({ assert }) => {
    const html = await loginPage('app_theme=%22%3E%3Cscript%3Eunwanted()%3C%2Fscript%3E')

    assert.equal(preferenceIn(html), 'system')
    assert.notInclude(html, 'unwanted')
  })
})
