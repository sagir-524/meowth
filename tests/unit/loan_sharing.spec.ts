import type Account from '#models/account'
import Loan from '#models/loan'
import LoanShare from '#models/loan_share'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { today } from '#utils/dates'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { findLoan } from '#services/loans/loan_query_service'
import { setSharing, sharingOf } from '#services/loans/loan_sharing_service'
import type { Member } from '#services/households/member'
import { createOtherHousehold, createPerson, leave, memberFor } from '#tests/helpers/households'
import { createAccount, giveAccess } from '#tests/helpers/ledger'
import LoanException from '#exceptions/loan_exception'

/**
 * Who a loan can be shared with, and by whom. What people can then do with it is in
 * "account_access.spec.ts", and who sees it in "private_reads.spec.ts".
 */

const GONE = 'This loan no longer exists'
const CANNOT_MANAGE = 'You cannot change this loan. Whoever added it can let you manage it'
const NOT_A_MEMBER = 'This person is not in this household'
const ONLY_ONCE = 'Choose each person only once'

const lending = (account: Account | null) => ({
  ...{ person: 'Rahim', direction: 'lent' as const, amount: 1_000, date: today() },
  ...{ dueOn: null, note: null, accountId: account?.id ?? null, predatesApp: account === null },
})

const shared = ({ id }: { id: number }) => ({ userId: id, shared: true, manage: false })
const managing = ({ id }: { id: number }) => ({ userId: id, shared: true, manage: true })
const without = ({ id }: { id: number }) => ({ userId: id, shared: false, manage: false })
/** Who is new to the loan. The alerts are in "loan_alerts.spec.ts". */
async function added(...input: Parameters<typeof setSharing>) {
  const { added: ids } = await setSharing(...input)
  return ids
}

const only = (...people: ReturnType<typeof shared>[]) => ({ everyone: false, people })
const everyone = (...people: ReturnType<typeof shared>[]) => ({ everyone: true, people })
const PRIVATE = only()

/** Ann added a loan from her account. Nobody else has a right on that. */
async function setup() {
  const ann = await createPerson({ fullName: 'Ann' })
  const [ben, cat, dan] = [
    await createPerson({ fullName: 'Ben' }),
    await createPerson({ fullName: 'Cat' }),
    await createPerson({ fullName: 'Dan' }),
  ]
  const bank = await createAccount({ name: 'Bank', userId: ann.id, openingBalance: 9_000 })
  const [asAnn, asBen, asCat, asDan] = [ann, ben, cat, dan].map(memberFor)
  const { loan } = await createLoan(lending(bank), asAnn)

  return { ann, ben, cat, dan, asAnn, asBen, asCat, asDan, bank, loan }
}

/** Everything saved about who a loan is shared with */
async function saved({ id }: Loan) {
  const { sharedWithEveryone } = await Loan.findOrFail(id)
  const shares = await LoanShare.query().where('loanId', id).orderBy('userId')
  return [sharedWithEveryone, shares.map(({ userId, canManage }) => [userId, canManage])]
}

async function assertRefused(
  assert: Assert,
  [field, message]: [string, string],
  write: () => Promise<unknown>
) {
  const error = await write().then(
    () => null,
    (reason) => reason
  )
  assert.instanceOf(error, LoanException)
  assert.deepEqual([error.field, error.message], [field, message])
}

test.group('Sharing a loan', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('replaces what was said before, and tells who is new', async ({ assert }) => {
    const { ann, ben, cat, dan, asAnn, asBen, loan } = await setup()
    assert.deepEqual(await saved(loan), [false, []])

    assert.deepEqual(await added(loan.id, only(managing(cat), shared(ben)), asAnn), [
      ben.id,
      cat.id,
    ])
    assert.deepEqual(await saved(loan), [
      false,
      [
        [ben.id, false],
        [cat.id, true],
      ],
    ])

    // Ben sees it already, Cat is left out, and Dan has nothing
    assert.deepEqual(await added(loan.id, only(managing(ben), without(dan)), asAnn), [])
    assert.deepEqual(await saved(loan), [false, [[ben.id, true]]])
    assert.isNull(await findLoan(memberFor(cat), loan.id))

    // By a manager: whoever acts is not told, nor is Ann, who sees it anyway
    assert.deepEqual(await added(loan.id, everyone(managing(ben)), asBen), [cat.id, dan.id])
    assert.deepEqual(await added(loan.id, PRIVATE, asAnn), [])
    assert.deepEqual(await saved(loan), [false, []])
    const fresh = await Loan.findOrFail(loan.id)
    assert.equal(fresh.createdBy, ann.id)
  })

  test('lets a manager see it too, and keeps no other rows with everyone', async ({ assert }) => {
    const { ben, cat, dan, asAnn, asBen, loan } = await setup()
    const people = [{ ...without(ben), manage: true }, shared(cat), without(dan)]

    await setSharing(loan.id, { everyone: false, people }, asAnn)
    assert.deepEqual(await saved(loan), [
      false,
      [
        [ben.id, true],
        [cat.id, false],
      ],
    ])
    await setSharing(loan.id, { everyone: true, people }, asAnn)
    assert.deepEqual(await saved(loan), [true, [[ben.id, true]]])

    const read = async (member: Member) => sharingOf(member, await Loan.findOrFail(loan.id))
    const sharing = { everyone: true, people: [{ userId: ben.id, manage: true }] }
    assert.deepEqual(await read(asAnn), sharing)
    assert.deepEqual(await read(asBen), sharing)
    // Cat sees the loan, but not who else does
    assert.isNull(await read(memberFor(cat)))

    // So without "everyone", Cat does not have it back
    await setSharing(loan.id, only(managing(ben)), asAnn)
    assert.isNull(await findLoan(memberFor(cat), loan.id))
  })

  test('is not news for those who see the loan by an account', async ({ assert }) => {
    const { ben, cat, asAnn, bank, loan } = await setup()
    await giveAccess(bank, ben, { view: true })

    assert.deepEqual(await added(loan.id, only(shared(ben), shared(cat)), asAnn), [cat.id])
    // And it stays theirs to see when the share goes
    await setSharing(loan.id, PRIVATE, asAnn)
    assert.isNotNull(await findLoan(memberFor(ben), loan.id))
  })

  test('is refused in an order that tells nothing', async ({ assert }) => {
    const { ann, ben, cat, dan, asAnn, asBen, asCat, asDan, loan } = await setup()
    const { owner: stranger } = await createOtherHousehold()
    await leave(dan)
    await setSharing(loan.id, only(managing(ben), shared(cat)), asAnn)
    const before = await saved(loan)
    const itself = [ann, stranger, { id: 0 }].map(managing)

    // Not theirs to see, or not there, whatever is asked for
    await setSharing(loan.id, only(managing(ben)), asAnn)
    for (const member of [asCat, asDan, memberFor(stranger)]) {
      for (const people of [[], itself]) {
        const input = { everyone: true, people }
        await assertRefused(assert, ['loan', GONE], () => setSharing(loan.id, input, member))
      }
    }
    for (const id of [2_147_483_000, 2_147_483_648, 0, 1.5]) {
      await assertRefused(assert, ['loan', GONE], () => setSharing(id, only(...itself), asAnn))
    }
    await setSharing(loan.id, only(managing(ben), shared(cat)), asAnn)

    await assertRefused(assert, ['loan', CANNOT_MANAGE], () =>
      setSharing(loan.id, only(...itself), asCat)
    )
    // The rights of whoever added it are not for others to say, nor for themselves
    const always = 'Ann can always see and manage the loan they added'
    for (const member of [asAnn, asBen]) {
      for (const one of [managing(ann), shared(ann), without(ann)]) {
        await assertRefused(assert, ['people', always], () =>
          setSharing(loan.id, only(managing(stranger), one, one), member)
        )
      }
    }
    for (const id of [stranger.id, dan.id, 2_147_483_000, 2_147_483_648, 0, -1, 1.5]) {
      for (const one of [managing({ id }), without({ id })]) {
        await assertRefused(assert, ['people', NOT_A_MEMBER], () =>
          setSharing(loan.id, only(managing(ben), one), asBen)
        )
      }
    }
    await assertRefused(assert, ['people', ONLY_ONCE], () =>
      setSharing(loan.id, only(managing(ben), shared(ben)), asAnn)
    )
    assert.deepEqual(await saved(loan), before)
  })

  test('a manager can do all but limit whoever added it', async ({ assert }) => {
    const { ben, cat, dan, asAnn, asBen, asCat, loan } = await setup()
    await setSharing(loan.id, only(managing(ben), managing(cat)), asAnn)

    // Also take it from another manager, and let someone new manage it
    assert.deepEqual(await added(loan.id, only(managing(ben), managing(dan)), asBen), [dan.id])
    await assertRefused(assert, ['loan', GONE], () => setSharing(loan.id, everyone(), asCat))
    // And from themselves
    assert.deepEqual(await added(loan.id, only(managing(dan)), asBen), [])
    assert.isNull(await findLoan(asBen, loan.id))
    assert.isNotNull(await findLoan(asAnn, loan.id))

    await setSharing(loan.id, everyone(managing(ben)), asAnn)
    // What is left is only to see it
    await setSharing(loan.id, everyone(), asBen)
    await assertRefused(assert, ['loan', CANNOT_MANAGE], () => setSharing(loan.id, PRIVATE, asBen))
  })

  test('the owner of the account it was made from says it too', async ({ assert }) => {
    const { ben, cat, asAnn, asBen, bank } = await setup()
    await giveAccess(bank, ben, { spend: true })
    const { loan } = await createLoan(lending(bank), asBen)

    assert.deepEqual(await added(loan.id, only(shared(cat)), asAnn), [cat.id])
    await assertRefused(
      assert,
      ['people', 'Ben can always see and manage the loan they added'],
      () => setSharing(loan.id, only(shared(ben)), asAnn)
    )
  })

  test('works for a loan that cannot be changed, and after its creator has left', async ({
    assert,
  }) => {
    const { ann, ben, cat, dan } = await setup()
    const [asBen, asCat] = [ben, cat].map(memberFor)
    // Ann owns this household and stays
    const own = await createAccount({ userId: ben.id, openingBalance: 5_000 })
    const { loan } = await createLoan(lending(own), asBen)
    const { loan: old } = await createLoan(lending(null), asBen)
    for (const { id } of [loan, old]) await setSharing(id, only(managing(cat)), asBen)
    await leave(ben)

    for (const { id } of [loan, old]) {
      // Ben is not told, and does not count as someone who sees it
      assert.deepEqual(await added(id, everyone(managing(cat)), asCat), [ann.id, dan.id])
      await assertRefused(
        assert,
        ['people', 'Ben can always see and manage the loan they added'],
        () => setSharing(id, only(managing(ben)), asCat)
      )
    }
  })

  test('whoever repaid a loan from before the app on their own account keeps it', async ({
    assert,
  }) => {
    const { ben, cat, dan, asAnn, asBen, asCat } = await setup()
    const own = await createAccount({ userId: ben.id })
    const { loan } = await createLoan(lending(null), asAnn)
    await setSharing(loan.id, only(shared(ben), shared(cat)), asAnn)
    await addRepayment(loan.id, { amount: 10, date: today(), accountId: own.id, note: null }, asBen)

    await setSharing(loan.id, PRIVATE, asAnn)

    assert.isNotNull(await findLoan(asBen, loan.id))
    assert.isNull(await findLoan(asCat, loan.id))
    // So sharing it with them again is no news
    assert.deepEqual(await added(loan.id, everyone(), asAnn), [cat.id, dan.id])
  })

  test('is part of the transaction it is given', async ({ assert }) => {
    const { ben, asAnn, loan } = await setup()
    const client = await db.transaction()

    assert.deepEqual(await added(loan.id, only(shared(ben)), asAnn, { client }), [ben.id])
    await client.rollback()

    assert.deepEqual(await saved(loan), [false, []])
  })
})
