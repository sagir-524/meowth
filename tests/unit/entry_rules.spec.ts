import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import { accountProblem, categoryProblem } from '#services/ledger/entry_rules'

const open = { name: 'Bank', archivedAt: null }
const archived = { name: 'Bank', archivedAt: DateTime.now() }
const may = { view: false, spend: true, manage: false }
const mayNot = { view: true, spend: false, manage: false }
const nothing = { view: false, spend: false, manage: false }

test.group('What is wrong with choosing an account', () => {
  test('nothing, if the person may use it', ({ assert }) => {
    assert.isNull(accountProblem(open, may, { kept: false, needsSpend: true }))
  })

  test('without rights it does not exist, like one that is not there', ({ assert }) => {
    const missing = 'This account does not exist'

    for (const kept of [true, false]) {
      assert.equal(accountProblem(undefined, may, { kept, needsSpend: false }), missing)
      assert.equal(accountProblem(open, undefined, { kept, needsSpend: false }), missing)
      assert.equal(accountProblem(archived, undefined, { kept, needsSpend: true }), missing)
    }
  })

  test('a private one does not exist either, but a transfer can go to it', ({ assert }) => {
    const missing = 'This account does not exist'

    assert.equal(accountProblem(open, nothing, { kept: false, needsSpend: true }), missing)
    assert.equal(accountProblem(archived, nothing, { kept: false, needsSpend: false }), missing)
    assert.isNull(accountProblem(open, nothing, { kept: false, needsSpend: false }))
    assert.isNull(accountProblem(archived, nothing, { kept: true, needsSpend: false }))
  })

  test('"Add expenses" is asked only where money leaves', ({ assert }) => {
    assert.match(
      accountProblem(open, mayNot, { kept: true, needsSpend: true })!,
      /^You cannot add expenses to "Bank"/
    )
    assert.isNull(accountProblem(open, mayNot, { kept: false, needsSpend: false }))
  })

  test('an archived one can only stay', ({ assert }) => {
    assert.equal(
      accountProblem(archived, may, { kept: false, needsSpend: true }),
      '"Bank" is archived. Choose another account'
    )
    assert.isNull(accountProblem(archived, may, { kept: true, needsSpend: true }))
  })
})

test.group('What is wrong with choosing a category', () => {
  const food = { name: 'Food', kind: 'expense', archivedAt: null } as const

  test('it has to be there and of the right kind, also one that is kept', ({ assert }) => {
    for (const kept of [true, false]) {
      assert.isNull(categoryProblem(food, 'expense', { kept }))
      assert.equal(categoryProblem(null, 'expense', { kept }), 'This category does not exist')
      assert.equal(categoryProblem(food, 'income', { kept }), '"Food" is not an income category')
    }
  })

  test('an archived one can only stay', ({ assert }) => {
    const old = { ...food, archivedAt: DateTime.now() }

    assert.equal(
      categoryProblem(old, 'expense', { kept: false }),
      '"Food" is archived. Choose another category'
    )
    assert.isNull(categoryProblem(old, 'expense', { kept: true }))
  })
})
