import { test } from '@japa/runner'
import {
  amountProblem,
  compactTaka,
  formatTaka,
  InvalidAmountError,
  MAX_AMOUNT,
  parseTaka,
  percentChange,
} from '#shared/money'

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

test.group('Amounts that someone gives', () => {
  test('refuses {amount}')
    .with([
      { amount: 0, problem: 'Enter an amount greater than zero' },
      { amount: -1, problem: 'Enter an amount greater than zero' },
      { amount: 10.5, problem: 'Enter an amount greater than zero' },
      { amount: Number.NaN, problem: 'Enter an amount greater than zero' },
      { amount: MAX_AMOUNT + 1, problem: 'The amount is too large' },
    ])
    .run(({ assert }, { amount, problem }) => {
      assert.equal(amountProblem(amount), problem)
    })

  test('takes everything between, and says what the amount is for', ({ assert }) => {
    assert.isNull(amountProblem(1))
    assert.isNull(amountProblem(MAX_AMOUNT))
    assert.equal(amountProblem(0, 'a limit'), 'Enter a limit greater than zero')
  })
})

test.group('Money for reports', () => {
  test('shortens {paisa} paisa to "{text}"')
    .with([
      { paisa: 0, text: '৳0' },
      { paisa: 50_000, text: '৳500' },
      { paisa: 250_000, text: '৳2.5K' },
      { paisa: 10_000_000, text: '৳1L' },
      { paisa: 12_500_000, text: '৳1.25L' },
      { paisa: 1_000_000_000, text: '৳1Cr' },
      { paisa: 250_000_000_000, text: '৳250Cr' },
      { paisa: -500_000, text: '-৳5K' },
    ])
    .run(({ assert }, { paisa, text }) => {
      assert.equal(compactTaka(paisa), text)
    })

  test('gives the change from {previous} to {current} as {percent} percent')
    .with([
      { current: 150, previous: 100, percent: 50 },
      { current: 50, previous: 100, percent: 50 },
      { current: 0, previous: 100, percent: 100 },
      { current: 100, previous: 100, percent: 0 },
      { current: 100, previous: 0, percent: null },
      { current: 0, previous: 0, percent: null },
      { current: 100, previous: -100, percent: 200 },
    ])
    .run(({ assert }, { current, previous, percent }) => {
      assert.strictEqual(percentChange(current, previous), percent)
    })
})
