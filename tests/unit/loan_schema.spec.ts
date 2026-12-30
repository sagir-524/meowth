import Loan from '#models/loan'
import LoanShare from '#models/loan_share'
import Notification from '#models/notification'
import type Transaction from '#models/transaction'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { createAccount, createCategory, createPerson, insertEntry } from '#tests/helpers/ledger'
import { createOtherHousehold, enter, leave } from '#tests/helpers/households'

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

  test('start every loan shared with nobody', async ({ assert }) => {
    const { loan } = await setup()
    const made = await loan()
    await made.refresh()

    assert.isFalse(made.sharedWithEveryone)
  })

  test('refuse shares that break the rules', async ({ assert }) => {
    const { person, loan } = await setup()
    const other = await createPerson()
    const { id: loanId } = await loan()
    const { household, owner: stranger } = await createOtherHousehold()
    const share = (fields: Partial<LoanShare> = {}) =>
      LoanShare.create({
        loanId,
        householdId: person.currentHouseholdId!,
        userId: other.id,
        canManage: false,
        ...fields,
      })
    await share()

    await assertRefused(assert, 'loan_shares_loan_id_user_id_unique', () => share())
    // Neither someone of another household, nor a loan of another one
    await assertRefused(assert, 'loan_shares_user_member_foreign', () =>
      share({ userId: stranger.id })
    )
    await assertRefused(assert, 'loan_shares_loan_foreign', () =>
      share({ householdId: household.id, userId: stranger.id })
    )
  })

  test('refuse to share with someone who has left', async ({ assert }) => {
    const { person, loan } = await setup()
    const [gone, other] = [await createPerson(), await createPerson()]
    const { id: loanId } = await loan()
    const householdId = person.currentHouseholdId!
    const share = (userId: number) =>
      LoanShare.create({ loanId, householdId, userId, canManage: false })
    await leave(gone)

    await assertRefused(assert, 'household_members_not_former', () => share(gone.id))
    const kept = await share(other.id)
    await assertRefused(assert, 'household_members_not_former', () =>
      kept.merge({ userId: gone.id }).save()
    )
  })

  test('end the shares of someone who leaves, and no others', async ({ assert }) => {
    const { person, loan } = await setup()
    const [leaving, other] = [await createPerson(), await createPerson()]
    const householdId = person.currentHouseholdId!
    const elsewhere = await createOtherHousehold()
    await enter(leaving, elsewhere.household)
    const shared = await loan()
    const theirs = await loan({ createdBy: leaving.id, sharedWithEveryone: true })
    const far = await loan({ householdId: elsewhere.household.id, createdBy: elsewhere.owner.id })
    const share = (of: Loan, userId: number) =>
      LoanShare.create({ loanId: of.id, householdId: of.householdId, userId, canManage: true })
    await share(shared, leaving.id)
    await share(shared, other.id)
    await share(theirs, other.id)
    await share(far, leaving.id)

    await leave({ id: leaving.id, householdId })

    const left = await LoanShare.query().orderBy('id')
    assert.deepEqual(
      left.map(({ loanId, userId }) => [loanId, userId]),
      [
        [shared.id, other.id],
        [theirs.id, other.id],
        [far.id, leaving.id],
      ]
    )
    await theirs.refresh()
    assert.isTrue(theirs.sharedWithEveryone)
  })

  test('delete the shares and alerts of a loan with it', async ({ assert }) => {
    const { person, loan } = await setup()
    const other = await createPerson()
    const [gone, stays] = [await loan(), await loan()]
    for (const { id: loanId, householdId } of [gone, stays]) {
      await LoanShare.create({ loanId, householdId, userId: other.id, canManage: false })
      await Notification.create({
        ...{ kind: 'loan_shared', householdId, loanId, name: 'Rahim' },
        ...{ amount: 1, outstanding: 1, createdBy: person.id },
      })
    }

    const { household: elsewhere } = await createOtherHousehold()
    await assertRefused(assert, 'notifications_loan_id_foreign', () =>
      Notification.create({
        ...{ kind: 'loan_shared', householdId: elsewhere.id, loanId: stays.id, name: 'Rahim' },
        ...{ amount: 1, outstanding: 1, createdBy: person.id },
      })
    )

    await gone.delete()

    const shares = await LoanShare.all()
    const alerts = await Notification.all()
    assert.deepEqual(
      shares.map(({ loanId }) => loanId),
      [stays.id]
    )
    assert.deepEqual(
      alerts.map(({ loanId }) => loanId),
      [stays.id]
    )
  })
})
