import { cspDirectives } from '#services/content_security_policy'
import { test } from '@japa/runner'

test.group('Content-Security-Policy directives', () => {
  test('never let production run inline or built scripts', ({ assert }) => {
    const all = Object.values(cspDirectives(false)).flat()
    const { scriptSrc, scriptSrcAttr, styleSrc, styleSrcAttr, connectSrc } = cspDirectives(false)

    assert.deepEqual(scriptSrc, [`'self'`, '@nonce'])
    assert.deepEqual(styleSrc, [`'self'`, '@nonce'])
    assert.deepEqual(scriptSrcAttr, [`'none'`])
    assert.deepEqual(styleSrcAttr, [`'none'`])
    assert.deepEqual(connectSrc, [`'self'`])
    assert.notInclude(all, `'unsafe-eval'`)
    assert.notInclude(all, `'unsafe-inline'`)
    for (const source of all) assert.notMatch(source, /^(wss?:|https?:|\*)/)
  })

  test('give development only the HMR socket and what its error page needs', ({ assert }) => {
    const development = cspDirectives(true)
    const production = cspDirectives(false)

    assert.deepEqual(development, {
      ...production,
      connectSrc: [`'self'`, 'ws:'],
      styleSrc: [`'self'`, `'unsafe-inline'`],
      styleSrcAttr: [`'unsafe-inline'`],
      scriptSrcAttr: [`'unsafe-inline'`],
    })
  })
})
