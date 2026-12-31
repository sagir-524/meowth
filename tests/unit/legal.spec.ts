import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import LegalGaps from '../../commands/legal_gaps.js'
import { LEGAL_DETAILS, openGaps } from '#services/system/legal'

test.group('What the legal pages still need', () => {
  test('is what has no value, or only spaces', ({ assert }) => {
    const details = {
      a: { label: 'A', value: null },
      b: { label: 'B', value: '  ' },
      c: { label: 'C', value: 'Given' },
    }

    assert.deepEqual(openGaps(details), [
      { key: 'a', label: 'A' },
      { key: 'b', label: 'B' },
    ])
  })

  // Does not fail while there are gaps: they are the operator's to fill
  test('is listed by "node ace legal:gaps"', async ({ assert, cleanup }) => {
    ace.ui.switchMode('raw')
    cleanup(() => ace.ui.switchMode('normal'))

    const command = await ace.create(LegalGaps, [])
    await command.exec()

    command.assertSucceeded()
    for (const { key } of openGaps()) command.assertLogMatches(new RegExp(`${key}: `))
    assert.isAtMost(openGaps().length, Object.keys(LEGAL_DETAILS).length)
  })
})
