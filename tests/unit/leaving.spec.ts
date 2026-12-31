import type Account from '#models/account'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Invitation from '#models/invitation'
import Loan from '#models/loan'
import LoanShare from '#models/loan_share'
import Notification from '#models/notification'
import type User from '#models/user'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { accessTo } from '#services/access/account_access_service'
import { findBalance } from '#services/accounts/balance_service'
import { currentMonth, today } from '#utils/dates'
import {
  createHousehold,
  findMember,
  joinHousehold,
  MAX_HOUSEHOLDS,
  switchHousehold,
} from '#services/households/household_service'
import type { Member } from '#services/households/member'
import {
  answerInvitation,
  cancelInvitation,
  invitationsFor,
  invitationsOf,
  invite,
  resendInvitation,
} from '#services/households/invitation_service'
import {
  asOwnerStays,
  beforeLeaving,
  endMembership,
  leaveHousehold,
  removeMember,
} from '#services/households/leaving_service'
import { createEntry } from '#services/ledger/ledger_service'
import { setSharing, sharingOf } from '#services/loans/loan_sharing_service'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  deleteLostRepayment,
  deleteRepayment,
  updateLoan,
  updateRepayment,
} from '#services/loans/loan_service'
import { findLoan, listLoans } from '#services/loans/loan_query_service'
import { passOnHousehold } from '#services/households/passing_on_service'
import { categoryTotals, contributions, monthSeries } from '#services/ledger/report_service'
import { markPaid, updateScheduledItem } from '#services/planning/scheduled_item_service'
import {
  costing,
  earn,
  family,
  LAST_MONTH,
  lending,
  move,
  PRIVATE,
  repaying,
  sharing,
  spend,
  type Family,
} from '#tests/helpers/former_member'
import { createOtherHousehold, createPerson, enter } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, IP, memberIn } from '#tests/helpers/invitations'
import { everyRow } from '#tests/helpers/household_to_delete'
import { createAccount, giveAccess } from '#tests/helpers/ledger'
import { forgetMails, invitationMails } from '#tests/helpers/mail'

const MISSING = 2_000_000_000
const NO_MEMBER = 'This person is not in this household'
const OWNER_STAYS =
  'You own this household, so you cannot leave it. Pass it on to another member first'

/** What the service says, and that it is meant for people */
async function refusal(work: () => Promise<unknown>) {
  try {
    await work()
  } catch (error) {
    const { name, message } = error as Error
    if (!['HouseholdException', 'InvitationException'].includes(name)) throw error
    return message
  }
  throw new Error('Expected a refusal')
}

const isCurrent = async ({ id: userId, householdId }: Member) => {
  const { leftAt } = await HouseholdMember.findByOrFail({ userId, householdId })
  return leftAt === null
}
const ownerIdOf = async ({ id }: Household) => {
  const { ownerId } = await Household.findOrFail(id)
  return ownerId
}

test.group('Leaving and removing', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  let home: Family
  group.each.setup(async () => {
    home = await family()
  })

  test('a member leaves, and saying so again changes nothing', async ({ assert }) => {
    const { asBen, household } = home

    const left = await leaveHousehold(asBen)
    assert.equal(left.household.id, household.id)
    assert.isFalse(left.repeated)
    assert.isFalse(await isCurrent(asBen))

    const again = await leaveHousehold(asBen)
    assert.isTrue(again.repeated)
  })

  test('the owner is told to pass the household on, and then can leave', async ({ assert }) => {
    const { asAnn, asBen, ben, household } = home
    assert.equal(await refusal(() => leaveHousehold(asAnn)), OWNER_STAYS)
    assert.isTrue(await isCurrent(asAnn))

    await passOnHousehold(ben.id, asAnn)
    await leaveHousehold(asAnn)
    assert.isFalse(await isCurrent(asAnn))
    assert.equal(await ownerIdOf(household), ben.id)
    assert.equal(await refusal(() => leaveHousehold(asBen)), OWNER_STAYS)
  })

  test('the refusal of PostgreSQL has the same words', async ({ assert }) => {
    const error = await db
      .transaction((client) => endMembership(home.asAnn, client))
      .catch((refused: unknown) => refused)

    assert.equal((asOwnerStays(error) as Error).message, OWNER_STAYS)
    const other = new Error('Something else')
    assert.strictEqual(asOwnerStays(other), other)
  })

  test('only the owner removes others, and not themselves', async ({ assert }) => {
    const { ann, cat, asAnn, asBen, asCat } = home
    const notOwner = 'Only the owner of this household can remove others'

    for (const id of [ann.id, cat.id, asBen.id, MISSING]) {
      assert.equal(await refusal(() => removeMember(id, asBen)), notOwner)
    }
    assert.match(await refusal(() => removeMember(ann.id, asAnn)), /^You cannot remove yourself/)
    for (const member of [asAnn, asBen, asCat]) assert.isTrue(await isCurrent(member))

    const { person } = await removeMember(cat.id, asAnn)
    assert.equal(person.id, cat.id)

    await removeMember(asBen.id, asAnn)
    assert.match(await refusal(() => removeMember(ann.id, asAnn)), /you can delete it instead$/)
    assert.isFalse(await isCurrent(asCat))
  })

  test('someone who left is answered like someone who does not exist', async ({ assert }) => {
    const { ben, asAnn } = home
    const { owner: stranger } = await createOtherHousehold()
    await removeMember(ben.id, asAnn)

    for (const id of [ben.id, stranger.id, MISSING, 0, 1.5, Number.NaN, 99_999_999_999]) {
      assert.equal(await refusal(() => removeMember(id, asAnn)), NO_MEMBER, `${id}`)
      assert.equal(await refusal(() => passOnHousehold(id, asAnn)), NO_MEMBER, `${id}`)
    }
  })

  test('another household of theirs opens, the one they joined first, or none', async ({
    assert,
  }) => {
    const { ben, asBen, household, asAnn } = home
    const { household: office } = await createOtherHousehold('Office')
    const { household: club } = await createOtherHousehold('Club')
    for (const other of [office, club]) await enter(ben, other)
    await switchHousehold(household.id, ben)

    const openNow = async () => {
      const member = await findMember(ben)
      return member?.householdId
    }

    await leaveHousehold(asBen)
    assert.equal(await openNow(), office.id)
    // Removed from one that is not open, so that nothing else opens
    const asOwner = { id: club.ownerId, householdId: club.id }
    await removeMember(ben.id, asOwner)
    assert.equal(await openNow(), office.id)
    await leaveHousehold(memberIn(ben, office))
    assert.isNull(await findMember(ben))
    assert.isTrue(await isCurrent(asAnn))
  })

  test('no balance changes for anybody, and no spending of the past', async ({ assert }) => {
    const { asAnn, asBen, asCat, ben, cat, annBank, benBank, benCash, food, salary } = home
    const catBank = await createAccount({ userId: cat.id, name: 'Cat', openingBalance: 20_000 })
    // All three pay, earn, move money and lend, this month and the last
    await createEntry(spend(catBank, food, 1_300, ben.id), asCat)
    await createEntry({ ...spend(catBank, food, 170), date: `${LAST_MONTH}-10` }, asCat)
    await createEntry(earn(catBank, salary, 2_100), asCat)
    await createEntry(move(catBank, benBank, 55), asCat)
    await createLoan(lending(catBank, 'Jamal'), asCat)

    const figures = async () => {
      const balances = []
      for (const { id } of [annBank, benBank, benCash, catBank]) {
        const found = await findBalance(id)
        balances.push(found!.balance)
      }
      const months = []
      for (const month of [currentMonth(), LAST_MONTH]) {
        const { members, totals } = await contributions(asAnn, month)
        const paid = members.map(({ person, ...sums }) => ({ ...sums, id: person.id }))
        months.push(paid, totals, await categoryTotals(asAnn, month, 'expense'))
      }
      const series = await monthSeries(asAnn, currentMonth(), 2)
      return { balances, months, spent: series.map(({ expense }) => expense) }
    }
    const before = await figures()
    // By hand: opening, less spending, with what "family" and the entries above move
    assert.deepEqual(before.balances, [
      90_000 - 200 - 40 + 30 - 1_000 + 70,
      50_000 - 300 - 110 + 900 + 40 - 30 + 60 - 1_000 + 55,
      0,
      20_000 - 1_300 - 170 + 2_100 - 55 - 1_000,
    ])

    await passOnHousehold(cat.id, asAnn)
    assert.deepEqual(await figures(), before)
    await removeMember(ben.id, asCat)
    assert.deepEqual(await figures(), before)
    await passOnHousehold(asAnn.id, asCat)
    await leaveHousehold(asCat)
    assert.deepEqual(await figures(), before)
    assert.isFalse(await isCurrent(asBen))
  })
})

test.group('Leaving with loans that are shared', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  let home: Family
  group.each.setup(async () => {
    home = await family()
  })

  const seenBy = async (member: Member) => {
    const loans = await listLoans(member)
    return loans.map(({ loan }) => loan.id).sort((a, b) => a - b)
  }
  const loanRefusal = async (work: () => Promise<unknown>) => {
    const error = await work().then(
      () => null,
      (reason: Error) => reason
    )
    if (error && !['LoanException', 'LedgerException'].includes(error.name)) throw error
    return error?.message ?? 'It was done'
  }

  test('those of whoever leaves stay with the others, who go on with them', async ({ assert }) => {
    const { asAnn, asBen, asCat, cat, annBank, loan, loanOfBen, oldLoan } = home
    const catBank = await createAccount({ userId: cat.id })
    await setSharing(oldLoan.id, sharing({ managedBy: [cat] }), asBen)
    await setSharing(loanOfBen.id, sharing({ managedBy: [cat] }, true), asBen)
    const { loan: onAnn } = await createLoan(lending(annBank, 'From Ann'), asBen)
    await setSharing(onAnn.id, sharing({ managedBy: [cat] }), asBen)
    await addRepayment(oldLoan.id, repaying(catBank, 100), asCat)

    await leaveHousehold(asBen)

    assert.deepEqual(await seenBy(asCat), [loanOfBen.id, oldLoan.id, onAnn.id])
    // Ann sees the one of everyone, and hers. The old one is no business of hers
    assert.deepEqual(await seenBy(asAnn), [loan.id, loanOfBen.id, onAnn.id])
    for (const { id } of [oldLoan, loanOfBen, onAnn]) {
      await addRepayment(id, repaying(catBank, 10), asCat)
    }
    await addRepayment(loanOfBen.id, repaying(annBank, 20), asAnn)
    const owed = await Promise.all(
      [oldLoan, loanOfBen, onAnn].map(async ({ id }) => (await findLoan(asCat, id))!.outstanding)
    )
    assert.deepEqual(owed, [890, 970, 990])

    // One on an account of the person who left stays as it is, but for who sees it
    const details = { ...lending(annBank, 'Changed'), amount: 1_000 }
    await updateLoan(oldLoan.id, { ...details, amount: 700 }, asCat)
    await updateLoan(onAnn.id, details, asCat)
    assert.match(
      await loanRefusal(() => updateLoan(loanOfBen.id, details, asCat)),
      /^This loan cannot be changed or deleted, because an entry of it is on/
    )
    await setSharing(loanOfBen.id, sharing({ managedBy: [cat] }), asCat)
    assert.deepEqual(await seenBy(asCat), [loanOfBen.id, oldLoan.id, onAnn.id])
    // It still used her account, and the creator is still not one of the people
    assert.include(await seenBy(asAnn), loanOfBen.id)
    const now = await Loan.findOrFail(loanOfBen.id)
    assert.deepEqual(await sharingOf(asCat, now), {
      everyone: false,
      people: [{ userId: cat.id, manage: true }],
    })

    for (const entry of (await findLoan(asCat, oldLoan.id))!.entries) {
      await deleteRepayment(entry.id, asCat)
    }
    await deleteLoan(oldLoan.id, asCat)
    assert.isNull(await Loan.find(oldLoan.id))
  })

  test('only those that nobody who stays can see count as hidden', async ({ assert }) => {
    const { asAnn, asBen, asCat, ann, ben, cat, household, annBank, benBank } = home
    const dan = await createPerson({ household, fullName: 'Dan' })
    const asDan = memberIn(dan, household)
    const [catBank, danBank] = [
      await createAccount({ userId: cat.id }),
      await createAccount({ userId: dan.id }),
    ]
    await giveAccess(annBank, cat, { spend: true })
    await giveAccess(annBank, dan, { spend: true })
    const names = new Map<number, string>()
    const add = async (name: string, account: Account | null, with_ = PRIVATE) => {
      const { loan } = await createLoan(lending(account, name), asBen)
      await setSharing(loan.id, with_, asBen)
      names.set(loan.id, name)
      return loan
    }
    await db
      .from('loans')
      .where('created_by', ben.id)
      .whereNotExists(db.from('transactions').whereColumn('loan_id', 'loans.id'))
      .delete()
    names.set(home.loanOfBen.id, 'of the family, private')

    for (const [kind, account] of [
      ['', benBank],
      ['old, ', null],
    ] as const) {
      await add(`${kind}private`, account)
      await add(`${kind}to everyone`, account, sharing({}, true))
      await add(`${kind}to Cat`, account, sharing({ to: [cat] }))
      await add(`${kind}to Dan`, account, sharing({ to: [dan] }))
      await add(`${kind}to Dan, who manages`, account, sharing({ managedBy: [dan] }))
      await add(`${kind}to Dan and Cat`, account, sharing({ to: [dan, cat] }))
      // Each of these was shared until they had repaid it
      for (const [title, by, bank] of [
        ['by Cat on her account', asCat, catBank],
        ['by Cat on the one of Ann', asCat, annBank],
        ['by Ann on that of Ben', asAnn, benBank],
        ['by Ben on that of Ann', asBen, annBank],
        ['by Dan on his', asDan, danBank],
      ] as const) {
        const { id } = await add(
          `${kind}repaid ${title}`,
          account,
          sharing({ to: [ann, cat, dan] })
        )
        await addRepayment(id, repaying(bank), by)
        await setSharing(id, PRIVATE, asBen)
      }
    }
    // Shared with him, or on his account, which is worth nothing any more
    await leaveHousehold(asDan)
    const { hiddenLoans } = await beforeLeaving(asBen)

    await leaveHousehold(asBen)

    const seen = new Set([...(await seenBy(asAnn)), ...(await seenBy(asCat))])
    const hidden = [...names].filter(([id]) => !seen.has(id)).map(([, name]) => name)
    assert.deepEqual(hidden, [
      ...['of the family, private', 'private', 'to Dan', 'to Dan, who manages'],
      ...['repaid by Ann on that of Ben', 'repaid by Dan on his'],
      ...['old, private', 'old, to Dan', 'old, to Dan, who manages'],
      ...['old, repaid by Cat on the one of Ann', 'old, repaid by Ann on that of Ben'],
      ...['old, repaid by Ben on that of Ann', 'old, repaid by Dan on his'],
    ])
    assert.equal(hiddenLoans, hidden.length)
  })

  test('a share ends with the membership, and only "everyone" covers them again', async ({
    assert,
  }) => {
    const { asAnn, asBen, asCat, ann, cat, household, loan, loanOfBen, oldLoan } = home
    const { household: office, owner: boss } = await createOtherHousehold('Office')
    await enter(cat, office)
    const asBoss = memberIn(boss, office)
    const { loan: elsewhere } = await createLoan(lending(null, 'Elsewhere'), asBoss)
    await setSharing(elsewhere.id, sharing({ managedBy: [cat] }), asBoss)
    await setSharing(loan.id, sharing({ managedBy: [cat] }), asAnn)
    await setSharing(loanOfBen.id, sharing({ managedBy: [cat] }, true), asBen)
    await setSharing(oldLoan.id, sharing({ to: [cat, ann] }), asBen)

    for (const end of [() => leaveHousehold(asCat), () => removeMember(cat.id, asAnn)]) {
      await end()
      const shares = await LoanShare.query().orderBy('id')
      assert.deepEqual(
        shares.map(({ loanId, userId }) => [loanId, userId]),
        [
          [elsewhere.id, cat.id],
          [oldLoan.id, ann.id],
        ]
      )
      assert.deepEqual(await seenBy(asCat), [])

      await joinHousehold(household.id, cat)
      assert.deepEqual(await seenBy(asCat), [loanOfBen.id])
      const found = (await findLoan(asCat, loanOfBen.id))!
      assert.isFalse(found.manage)
      assert.isNull(await sharingOf(asCat, found.loan))
    }
    const there = memberIn(cat, office)
    assert.isTrue((await findLoan(there, elsewhere.id))!.manage)
  })

  test('someone who has left can do nothing with a loan, also not with their own', async ({
    assert,
  }) => {
    const { asAnn, asBen, asCat, ann, cat, annBank, benBank, loan } = home
    const catBank = await createAccount({ userId: cat.id })
    const all = sharing({ to: [ann], managedBy: [cat] })
    // Of Ben, without any entry, and repaid by those who will have left. And one of Ann
    const { loan: untouched } = await createLoan(lending(null, 'Untouched'), asBen)
    const { loan: repaid } = await createLoan(lending(null, 'Repaid'), asBen)
    const { loan: onAnn } = await createLoan(lending(annBank, 'On Ann'), asBen)
    for (const { id } of [untouched, repaid, onAnn]) await setSharing(id, all, asBen)
    await setSharing(loan.id, sharing({ managedBy: [cat] }, true), asAnn)
    const byCat = await addRepayment(repaid.id, repaying(catBank), asCat)
    const byBen = await addRepayment(repaid.id, repaying(benBank), asBen)
    // Ann keeps all of them
    for (const { id } of [untouched, repaid, onAnn]) {
      await setSharing(id, sharing({ managedBy: [cat, ann] }), asBen)
    }
    for (const member of [asCat, asBen]) await leaveHousehold(member)
    const before = await everyRow()
    const done: string[] = []

    for (const [name, member, bank] of [
      ['Ben', asBen, benBank],
      ['Cat', asCat, catBank],
    ] as const) {
      for (const { id, person } of [untouched, repaid, onAnn, loan]) {
        for (const [title, work] of Object.entries({
          'change': () => updateLoan(id, lending(annBank, 'Changed'), member),
          'change the money of': () =>
            updateLoan(id, { ...lending(bank, 'Changed'), amount: 5_000 }, member),
          'share': () => setSharing(id, sharing({ to: [ann] }, true), member),
          'hide': () => setSharing(id, PRIVATE, member),
          'repay': () => addRepayment(id, repaying(bank), member),
          'repay on the account of Ann': () => addRepayment(id, repaying(annBank), member),
          'delete': () => deleteLoan(id, member),
        })) {
          if ((await loanRefusal(work)) === 'It was done') {
            done.push(`${name} could ${title} "${person}"`)
          }
        }
      }
      for (const { id } of [byCat, byBen]) {
        for (const work of [
          () => updateRepayment(id, repaying(bank, 5), member),
          () => deleteRepayment(id, member),
          () => deleteLostRepayment(id, member),
        ]) {
          if ((await loanRefusal(work)) === 'It was done') done.push(`${name}: a repayment`)
        }
      }
    }
    assert.deepEqual(done, [])
    assert.deepEqual(await everyRow(), before)
    assert.includeMembers(await seenBy(asAnn), [untouched.id, repaid.id, onAnn.id])
  })
})

test.group('What someone should know before leaving', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  let home: Family
  group.each.setup(async () => {
    home = await family()
  })

  test('counts the open loans that nobody who stays can see', async ({ assert }) => {
    const { asAnn, asBen, asCat, annBank, benBank, loanOfBen, oldLoan } = home
    const hidden = async (member = asBen) => {
      const { hiddenLoans } = await beforeLeaving(member)
      return hiddenLoans
    }
    // Ann sees the one on his account until he leaves, and never the old one
    assert.equal(await hidden(), 2)
    assert.equal(await hidden(asCat), 0)

    // In another household, and not of this one
    const { household: office } = await createOtherHousehold('Office')
    await enter(home.ben, office)
    await createLoan(lending(benBank), memberIn(home.ben, office))
    assert.equal(await hidden(), 2)

    // On an account of someone who stays, who then sees it. An old one stays private
    await addRepayment(loanOfBen.id, repaying(annBank, 5), asBen)
    await addRepayment(oldLoan.id, repaying(annBank, 5), asBen)
    assert.equal(await hidden(), 1)
    // Settled
    await addRepayment(oldLoan.id, repaying(benBank, 995), asBen)
    assert.equal(await hidden(), 0)
    assert.lengthOf(await listLoans(asAnn), 2)
  })

  test('is what is really hidden after it', async ({ assert }) => {
    const { asAnn, asBen, asCat, annBank, benBank } = home
    const { loan: shared } = await createLoan(lending(benBank, 'Shared'), asBen)
    await addRepayment(shared.id, repaying(annBank), asBen)
    await createLoan(lending(annBank, 'From Ann'), asBen)
    const { hiddenLoans } = await beforeLeaving(asBen)
    const visible = await listLoans(asBen)
    const own = visible.filter(({ loan }) => loan.createdBy === asBen.id)

    await leaveHousehold(asBen)

    const seen = new Set<number>()
    for (const member of [asAnn, asCat]) {
      for (const { loan } of await listLoans(member)) seen.add(loan.id)
    }
    assert.equal(own.filter(({ loan }) => !seen.has(loan.id)).length, hiddenLoans)
    assert.equal(hiddenLoans, 2)
  })

  test('a loan on an account of someone who left before counts too', async ({ assert }) => {
    const { asBen, asCat, cat, asAnn, ben } = home
    const catBank = await createAccount({ userId: cat.id })
    await giveAccess(catBank, ben, { spend: true })
    const { loan } = await createLoan(lending(home.benBank), asBen)
    await addRepayment(loan.id, repaying(catBank), asBen)
    const hidden = async () => {
      const { hiddenLoans } = await beforeLeaving(asBen)
      return hiddenLoans
    }
    assert.equal(await hidden(), 2)
    await removeMember(asCat.id, asAnn)
    assert.equal(await hidden(), 3)
    assert.isTrue(await isCurrent({ id: ben.id, householdId: asBen.householdId }))
  })

  test('says whether an unpaid cost is set to an account of theirs', async ({ assert }) => {
    const { asAnn, asBen, asCat, rent, gym, food, benBank, annBank } = home
    const planned = async (member: Member) => {
      const { hasScheduledCosts } = await beforeLeaving(member)
      return hasScheduledCosts
    }
    assert.isTrue(await planned(asBen))
    assert.isFalse(await planned(asCat))

    // One for them, on the account of someone else, is not
    await updateScheduledItem(rent.id, costing('Rent', food, annBank, asBen.id), asAnn)
    assert.isFalse(await planned(asBen))

    const once = { ...costing('Gym', food, benBank), frequency: 'once' as const }
    await updateScheduledItem(gym.id, once, asBen)
    assert.isTrue(await planned(asBen))
    const payment = { dueOn: today(), amount: 700, date: today(), fromAccountId: benBank.id }
    await markPaid(gym.id, payment, asBen)
    assert.isFalse(await planned(asBen))
  })
})

test.group('Passing a household on', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    forgetMails()
    return limiter.clear(['memory'])
  })
  group.each.setup(() => () => invitationsSettled())

  let home: Family
  group.each.setup(async () => {
    home = await family()
  })

  test('is for the owner, to another member', async ({ assert }) => {
    const { asAnn, asBen, asCat, ann, ben, cat, household } = home
    const notOwner = 'Only the owner of this household can pass it on'

    for (const id of [ann.id, ben.id, cat.id, MISSING]) {
      assert.equal(await refusal(() => passOnHousehold(id, asBen)), notOwner)
    }
    assert.equal(
      await refusal(() => passOnHousehold(ann.id, asAnn)),
      'This household is yours already'
    )
    assert.equal(await ownerIdOf(household), ann.id)

    const { person } = await passOnHousehold(cat.id, asAnn)
    assert.equal(person.id, cat.id)
    assert.equal(await ownerIdOf(household), cat.id)
    // A second press, by someone who is the owner no more
    assert.equal(await refusal(() => passOnHousehold(cat.id, asAnn)), notOwner)
    assert.isTrue(await isCurrent(asCat))
  })

  test('leaves the owner before a member with the same rights', async ({ assert }) => {
    const { asAnn, asBen, ben, annBank, benBank } = home
    const rights = async () => {
      const ids = [annBank, benBank].map(({ id }: Account) => id)
      return [...(await accessTo(asAnn, ids)), ...(await accessTo(asBen, ids))]
    }
    const before = await rights()
    await passOnHousehold(ben.id, asAnn)

    assert.isTrue(await isCurrent(asAnn))
    assert.deepEqual(await rights(), before)
  })

  test('is not refused for someone who owns the most they can', async ({ assert }) => {
    const { asAnn, ann, ben, household } = home
    for (let index = 0; index < MAX_HOUSEHOLDS; index++) {
      await createHousehold({ name: `Of Ben ${index}` }, ben)
    }

    await passOnHousehold(ben.id, asAnn)
    assert.equal(await ownerIdOf(household), ben.id)
    assert.match(
      await refusal(() => createHousehold({ name: 'More' }, ben)),
      /which is the most you can/
    )
    // Ann has room for one more again
    for (let index = 0; index < MAX_HOUSEHOLDS; index++) {
      await createHousehold({ name: `Of Ann ${index}` }, ann)
    }
    assert.match(await refusal(() => createHousehold({ name: 'More' }, ann)), /the most you can/)
  })

  const guest = (email: string) => createPerson({ email, household: null, fullName: 'Gita' })
  const alertsTo = async ({ id }: User) => {
    const rows = await Notification.query()
      .whereIn(
        'id',
        db.from('notification_recipients').select('notification_id').where('user_id', id)
      )
      .orderBy('id')
    return rows.map(({ kind }) => kind)
  }

  test('gives the new owner the unanswered invitations, which stay valid', async ({ assert }) => {
    const { asAnn, asBen, ann, ben, household } = home
    const [person, refuser] = [await guest('gita@example.com'), await guest('no@example.com')]
    const open = await inviteTo(household, person.email)
    const old = await inviteTo(household, 'late@example.com')
    await old.merge({ expiresAt: DateTime.now().minus({ days: 1 }) }).save()
    const declined = await inviteTo(household, refuser.email)
    await answerInvitation(declined.id, 'declined', refuser)
    const before = open.serialize()

    await passOnHousehold(ben.id, asAnn)

    const invitedBy = async ({ id }: Invitation) => {
      const row = await Invitation.findOrFail(id)
      return row.invitedBy
    }
    assert.equal(await invitedBy(open), ben.id)
    assert.equal(await invitedBy(old), ben.id)
    assert.equal(await invitedBy(declined), ann.id)
    await open.refresh()
    assert.equal(open.hash, before.hash)
    assert.isNull(await invitationsOf(asAnn))
    assert.lengthOf((await invitationsOf(asBen))!, 3)
    const [received] = await invitationsFor(person)
    assert.equal(received.inviter.id, ben.id)

    // The answer goes to the new owner. The one before keeps what they were told
    await answerInvitation(open.id, 'accepted', person)
    await invitationsSettled()
    assert.deepEqual(await alertsTo(ann), ['invite_declined'])
    assert.deepEqual(await alertsTo(ben), ['invite_accepted'])
    assert.isTrue(await isCurrent(memberIn(person, household)))
  })

  test('only the new owner sends them again, cancels them and invites', async ({ assert }) => {
    const { asAnn, asBen, ben, household } = home
    const person = await guest('gita@example.com')
    const open = await inviteTo(household, person.email)
    await passOnHousehold(ben.id, asAnn)
    const now = Promise.resolve()

    for (const work of [
      () => resendInvitation(open.id, asAnn, IP, now),
      () => cancelInvitation(open.id, asAnn),
      () => invite('new@example.com', asAnn, IP, now),
    ]) {
      assert.equal(await refusal(work), 'Only the owner of this household can invite others')
    }

    await resendInvitation(open.id, asBen, IP, now)
    await invitationsSettled()
    const mails = await invitationMails(person.email)
    assert.lengthOf(mails, 2)
    // Told once in the app, however often it is sent
    assert.deepEqual(await alertsTo(person), ['invited'])
    const cancelled = await cancelInvitation(open.id, asBen)
    assert.equal(cancelled.outcome, 'cancelled')
    assert.equal(
      await refusal(() => answerInvitation(open.id, 'accepted', person)),
      'This invitation was cancelled'
    )
  })
})
