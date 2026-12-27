import { createPerson, loanColumns } from '#tests/helpers/ledger'
import Account from '#models/account'
import Transaction from '#models/transaction'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'

async function createLoans(amounts: number[], date = '2026-01-31') {
  const user = await createPerson()
  const account = await Account.create({ name: 'Types', type: 'bank', userId: user.id })

  const columns = await loanColumns(user)

  return Transaction.createMany(
    amounts.map((amount) => ({
      householdId: user.currentHouseholdId!,
      fromOwnerId: user.id,
      ...columns,
      type: 'loan' as const,
      amount,
      date,
      fromAccountId: account.id,
      createdBy: user.id,
    }))
  )
}

test.group('PostgreSQL types: money', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('arrives as a number from models, queries and sums', async ({ assert }) => {
    const [first] = await createLoans([Number.MAX_SAFE_INTEGER - 5, 5])

    const loaded = await Transaction.findOrFail(first.id)
    assert.strictEqual(loaded.amount, Number.MAX_SAFE_INTEGER - 5)
    const row = await db.from('transactions').where('id', first.id).select('amount').first()
    assert.strictEqual(row.amount, Number.MAX_SAFE_INTEGER - 5)

    const [total] = await db.from('transactions').sum('amount as sum').count('* as count')
    assert.deepEqual(total, { sum: Number.MAX_SAFE_INTEGER, count: 2 })

    const { rows } = await db.rawQuery('select sum(-amount) as sum from transactions')
    assert.strictEqual(rows[0].sum, Number.MIN_SAFE_INTEGER)
  })

  test('keeps the sum of nothing null', async ({ assert }) => {
    const [row] = await db.from('transactions').sum('amount as sum')

    assert.isNull(row.sum)
  })

  test('throws when a sum is too large', async ({ assert }) => {
    await createLoans([Number.MAX_SAFE_INTEGER, 1])

    await assert.rejects(() => db.from('transactions').sum('amount'), /not a safe integer/)
  })

  test('throws for {$self}')
    .with([
      '9007199254740992::bigint',
      '-9007199254740992::bigint',
      '9007199254740993::numeric',
      '1.5::numeric',
      "'NaN'::numeric",
    ])
    .run(async ({ assert }, value) => {
      await assert.rejects(() => db.rawQuery(`select ${value} as value`), /not a safe integer/)
    })
})

test.group('PostgreSQL types: plain dates', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    const zone = process.env.TZ
    return () => {
      if (zone === undefined) {
        delete process.env.TZ
      } else {
        process.env.TZ = zone
      }
    }
  })

  test('stay the same day in {zone}')
    .with([
      { zone: 'UTC', offset: 0 },
      { zone: 'Asia/Dhaka', offset: -360 },
      { zone: 'Pacific/Kiritimati', offset: -840 },
      { zone: 'Pacific/Pago_Pago', offset: 660 },
    ])
    .run(async ({ assert }, { zone, offset }) => {
      process.env.TZ = zone
      assert.equal(new Date().getTimezoneOffset(), offset)

      const [{ id }] = await createLoans([100])
      const loaded = await Transaction.findOrFail(id)
      assert.strictEqual(loaded.date, '2026-01-31')
      assert.strictEqual(loaded.serialize().date, '2026-01-31')

      const { rows } = await db.rawQuery('select date, date::text as stored from transactions')
      assert.deepEqual(rows, [{ date: '2026-01-31', stored: '2026-01-31' }])
      assert.lengthOf(await Transaction.query().where('date', '2026-01-31'), 1)
    })
})
