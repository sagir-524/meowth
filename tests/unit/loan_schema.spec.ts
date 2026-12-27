import Loan from '#models/loan'
import type Transaction from '#models/transaction'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { createAccount, createCategory, createPerson, insertEntry } from '#tests/helpers/ledger'

/** Runs in a savepoint, because a failed statement would end the transaction of the test */
async function assertRefused(assert: Assert, constraint: string, write: () => Promise<unknown>) {
  const savepoint = await db.transaction()
  try {
    await write()
  } catch (error) {
    const { constraint: refusedBy, message } = error as Error & { constraint?: string }
    assert.equal(refusedBy, constraint, message)
    return
  } finally {
    await savepoint.rollback()
  }
  assert.fail(`Expected "${constraint}" to refuse this`)
}

async function setup() {
  const person = await createPerson()
  const account = await createAccount()
  const loan = (fields: Partial<Loan> = {}) =>
    Loan.create({
      person: 'Rahim',
      direction: 'lent',
      amount: 1,
      date: '2026-01-31',
      householdId: person.currentHouseholdId!,
      createdBy: person.id,
      ...fields,
    })
  const entry = (fields: Partial<Transaction>) =>
    insertEntry({
      type: 'loan',
      amount: 1,
      date: '2026-01-31',
      fromAccountId: account.id,
      createdBy: person.id,
      ...fields,
    })

  return { person, account, loan, entry }
}

test.group('Loan tables', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('refuse loans that break the rules', async ({ assert }) => {
    const { loan } = await setup()
    await loan({ dueOn: '2026-01-31' })

    const cases: [string, Partial<Loan>][] = [
      ['loans_person_check', { person: '  ' }],
      ['loans_direction_check', { direction: 'given' as any }],
      ['loans_amount_check', { amount: 0 }],
      ['loans_due_on_check', { dueOn: '2026-01-30' }],
    ]
    for (const [constraint, fields] of cases) {
      await assertRefused(assert, constraint, () => loan(fields))
    }
  })

  test('give every loan entry, and only those, a loan and a part', async ({ assert }) => {
    const { loan, entry } = await setup()
    const { id: loanId } = await loan()
    const food = await createCategory()
    const expense = { type: 'expense' as const, categoryId: food.id }

    await assertRefused(assert, 'transactions_loan_id_check', () => entry({}))
    await assertRefused(assert, 'transactions_loan_id_check', () =>
      entry({ loanPart: 'repayment' })
    )
    await assertRefused(assert, 'transactions_loan_id_check', () => entry({ ...expense, loanId }))
    await assertRefused(assert, 'transactions_loan_part_check', () => entry({ loanId }))
    await assertRefused(assert, 'transactions_loan_part_check', () =>
      entry({ loanId, loanPart: 'interest' as any })
    )
    await assertRefused(assert, 'transactions_loan_part_check', () =>
      entry({ ...expense, loanPart: 'opening' })
    )
    await assertRefused(assert, 'transactions_loan_id_foreign', () =>
      entry({ loanId: 0, loanPart: 'repayment' })
    )
  })

  test('allow one opening entry a loan, and keep a loan with entries', async ({ assert }) => {
    const { loan, entry } = await setup()
    const first = await loan()
    const second = await loan()

    await entry({ loanId: first.id, loanPart: 'opening' })
    await entry({ loanId: second.id, loanPart: 'opening' })
    await entry({ loanId: first.id, loanPart: 'repayment' })
    await entry({ loanId: first.id, loanPart: 'repayment' })

    await assertRefused(assert, 'transactions_loan_opening_unique', () =>
      entry({ loanId: first.id, loanPart: 'opening' })
    )
    await assertRefused(assert, 'transactions_loan_id_foreign', () => first.delete())

    // Someone who only added a loan cannot be deleted either
    const other = await createPerson()
    await loan({ createdBy: other.id })
    await assertRefused(assert, 'loans_created_by_foreign', () => other.delete())
  })
})
