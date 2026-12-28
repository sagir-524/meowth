import type Account from '#models/account'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Invitation from '#models/invitation'
import Notification from '#models/notification'
import type User from '#models/user'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { accessTo } from '#services/account_access'
import { findBalance } from '#services/balances'
import { currentMonth, today } from '#services/dates'
import {
  createHousehold,
  findMember,
  MAX_HOUSEHOLDS,
  switchHousehold,
  type Member,
} from '#services/households'
import {
  answerInvitation,
  cancelInvitation,
  invitationsFor,
  invitationsOf,
  invite,
  resendInvitation,
} from '#services/invitations'
import {
  asOwnerStays,
  beforeLeaving,
  endMembership,
  leaveHousehold,
  removeMember,
} from '#services/leaving'
import { createEntry } from '#services/ledger'
import { addRepayment, createLoan, listLoans } from '#services/loans'
import { passOnHousehold } from '#services/passing_on'
import { categoryTotals, contributions, monthSeries } from '#services/reports'
import { markPaid, updateScheduledItem } from '#services/scheduled_items'
import {
  costing,
  earn,
  family,
  LAST_MONTH,
  lending,
  move,
  repaying,
  spend,
  type Family,
} from '#tests/helpers/former_member'
import { createOtherHousehold, createPerson, enter } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, IP, memberIn } from '#tests/helpers/invitations'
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
    if (!['HouseholdError', 'InvitationError'].includes(name)) throw error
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
