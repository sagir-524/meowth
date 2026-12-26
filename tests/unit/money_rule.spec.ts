import vine, { errors } from '@vinejs/vine'
import { test } from '@japa/runner'
import { taka } from '#validators/money'
import { MAX_AMOUNT } from '#services/ledger'
import { formatTaka } from '#services/money'

async function check(amount: unknown, options?: { allowNegative?: boolean }) {
  const validator = vine.create({ amount: taka(options) })
  try {
    const output = await validator.validate({ amount })
    return output.amount
  } catch (error) {
    if (!(error instanceof errors.E_VALIDATION_ERROR)) throw error
    return error.messages.map((one: { field: string; message: string }) => [one.field, one.message])
  }
}

test.group('Money rule', () => {
  test('turns "{$self.text}" into {$self.paisa} paisa')
    .with([
      { text: '0', paisa: 0 },
      { text: '1,23,456.7', paisa: 12_345_670 },
      { text: ' 250.05 ', paisa: 25_005 },
    ])
    .run(async ({ assert }, { text, paisa }) => {
      assert.strictEqual(await check(text), paisa)
    })

  test('takes a minus sign only when allowed', async ({ assert }) => {
    assert.strictEqual(await check('-5', { allowNegative: true }), -500)
    assert.deepEqual(await check('-5'), [['amount', 'The amount cannot be negative']])
  })

  test('puts the message of the parser on the field', async ({ assert }) => {
    assert.deepEqual(await check('twelve'), [['amount', 'Enter an amount such as 1,23,456.78']])
    assert.deepEqual(await check('1.234'), [
      ['amount', 'The amount can have at most 2 decimal places'],
    ])
  })

  test('is capped at the largest amount, either way', async ({ assert }) => {
    const largest = formatTaka(MAX_AMOUNT)
    const tooLarge = formatTaka(MAX_AMOUNT + 1)

    assert.strictEqual(await check(largest), MAX_AMOUNT)
    assert.deepEqual(await check(tooLarge), [['amount', 'The amount is too large']])
    assert.deepEqual(await check(`-${tooLarge}`, { allowNegative: true }), [
      ['amount', 'The amount is too large'],
    ])
  })

  test('is required', async ({ assert }) => {
    assert.lengthOf((await check(null)) as unknown[], 1)
    assert.lengthOf((await check('  ')) as unknown[], 1)
  })
})
