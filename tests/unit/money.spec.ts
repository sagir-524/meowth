import { test } from '@japa/runner'
import { formatTaka, InvalidAmountError, parseTaka } from '#services/money'

test.group('Money', () => {
  test('reads "{text}" as {paisa} paisa')
    .with([
      { text: '0', paisa: 0 },
      { text: '0.01', paisa: 1 },
      { text: '5', paisa: 500 },
      { text: '1,234.5', paisa: 123_450 },
      { text: '1234.50', paisa: 123_450 },
      { text: ' 99,999 ', paisa: 9_999_900 },
      { text: '1,23,456.78', paisa: 12_345_678 },
      { text: '1,23,45,678', paisa: 1_234_567_800 },
      { text: '007', paisa: 700 },
      // These are wrong when multiplied by 100 as floats
      { text: '1.15', paisa: 115 },
      { text: '4.35', paisa: 435 },
      { text: '1,00,00,000.29', paisa: 1_000_000_029 },
      { text: '90071992547409.91', paisa: Number.MAX_SAFE_INTEGER },
    ])
    .run(({ assert }, { text, paisa }) => {
      assert.strictEqual(parseTaka(text), paisa)
    })

  test('refuses "{$self}"')
    .with([
      '',
      '   ',
      '.',
      '.5',
      '5.',
      '1.234',
      '1.2.3',
      '1,2345',
      '12,34',
      '1234,567',
      '123,456',
      '1,234,567',
      '0,123',
      ',123',
      '1,,234',
      '1,234,',
      '1.2,3',
      '1 234',
      '1e3',
      '0x10',
      'Infinity',
      'NaN',
      'abc',
      '৳5',
      '১২৩',
      '+5',
      '--5',
      '-5',
      '-0',
      '90071992547409.92',
      '9'.repeat(400),
    ])
    .run(({ assert }, text) => {
      assert.throws(() => parseTaka(text), InvalidAmountError as any)
    })

  test('reads a minus sign only when allowed', ({ assert }) => {
    const signed = (text: string) => parseTaka(text, { allowNegative: true })

    assert.strictEqual(signed('-1,234.5'), -123_450)
    assert.strictEqual(signed('1,234.5'), 123_450)
    assert.strictEqual(signed('-90071992547409.91'), Number.MIN_SAFE_INTEGER)
    assert.isTrue(Object.is(signed('-0.00'), 0))
    for (const text of ['-', '--5', '5-', '- 5', '-90071992547409.92']) {
      assert.throws(() => signed(text), InvalidAmountError as any)
    }
  })

  test('writes {paisa} paisa as "{text}"')
    .with([
      { paisa: 0, text: '0.00' },
      { paisa: 1, text: '0.01' },
      { paisa: -5, text: '-0.05' },
      { paisa: 99_999, text: '999.99' },
      { paisa: 100_000, text: '1,000.00' },
      { paisa: 9_999_900, text: '99,999.00' },
      { paisa: 12_345_678, text: '1,23,456.78' },
      { paisa: -1_234_567_800, text: '-1,23,45,678.00' },
      { paisa: Number.MAX_SAFE_INTEGER, text: '9,00,71,99,25,47,409.91' },
    ])
    .run(({ assert }, { paisa, text }) => {
      assert.equal(formatTaka(paisa), text)
      assert.strictEqual(parseTaka(text, { allowNegative: true }), paisa)
    })

  test('does not write {$self}, which is not whole paisa')
    .with([0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])
    .run(({ assert }, value) => {
      assert.throws(() => formatTaka(value), RangeError as any)
    })
})
