import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Invitation from '#models/invitation'
import NotificationRecipient from '#models/notification_recipient'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import { createHousehold, joinHousehold, switchHousehold, type Member } from '#services/households'
import { answerInvitation, cancelInvitation, invite, resendInvitation } from '#services/invitations'
import { leaveHousehold, removeMember } from '#services/leaving'
import { createEntry } from '#services/ledger'
import { passOnHousehold } from '#services/passing_on'
import { family, spend, type Family } from '#tests/helpers/former_member'
import { createOtherHousehold, createPerson, enter } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, IP, memberIn } from '#tests/helpers/invitations'
import { waitForLocks } from '#tests/helpers/ledger'
import { forgetMails } from '#tests/helpers/mail'

/**
 * Leaving, removing and passing on at the same moment as each other, and as whatever
 * else is about members. These need rows that other connections can see, so there is no
 * transaction around them, and all rows are deleted after each.
 */

const TABLES = ['scheduled_items', 'transactions', 'loans', 'accounts', 'households', 'users']

const NO_MEMBER = 'This person is not in this household'
const OWNER_STAYS = /^You own this household, so you cannot leave it/
const NOT_OWNER = /^Only the owner of this household can/

type Work = () => Promise<unknown>

test.group('Leaving, removing and passing on at once', (group) => {
  let home: Family

  group.each.setup(async () => {
    forgetMails()
    await limiter.clear(['memory'])
    home = await family()
    return async () => {
      await invitationsSettled()
      for (const table of TABLES) await db.from(table).delete()
    }
  })

  /** What each says, null if it was done. Never a deadlock, or another refusal of PostgreSQL */
  async function messages(work: Promise<unknown>[]) {
    const settled = await Promise.allSettled(work)
    return settled.map((one) => {
      if (one.status === 'fulfilled') return null
      const { name, message } = one.reason as Error
      if (!['HouseholdError', 'InvitationError', 'LedgerError'].includes(name)) throw one.reason
      return message
    })
  }

  /**
   * Holds the household until all of these wait for it, so that they come in this order.
   * At most three, as there are five connections, and this needs two.
   */
  async function inOrder(...work: Work[]) {
    const client = await db.transaction()
    try {
      const { id } = home.household
      await client.rawQuery('select id from households where id = ? for update', [id])
      const running: Promise<unknown>[] = []
      for (const start of work) {
        running.push(start())
        // Until it is waited for below
        running.at(-1)!.catch(() => {})
        await waitForLocks(running.length)
      }
      await client.commit()
      return await messages(running)
    } finally {
      if (!client.isCompleted) await client.rollback()
    }
  }

  const isCurrent = async ({ id: userId, householdId }: Member) => {
    const row = await HouseholdMember.query().where({ userId, householdId }).first()
    return row !== null && row.leftAt === null
  }
  const ownerId = async () => {
    const household = await Household.findOrFail(home.household.id)
    return household.ownerId
  }

  test('two removals of one person', async ({ assert }) => {
    const { ben, asAnn, asBen } = home
    const remove = () => removeMember(ben.id, asAnn)

    assert.deepEqual(await inOrder(remove, remove), [null, NO_MEMBER])
    assert.isFalse(await isCurrent(asBen))
  })

  test('a removal while they leave', async ({ assert }) => {
    const { ben, household, asAnn, asBen } = home
    let repeated: boolean | undefined
    const remove = () => removeMember(ben.id, asAnn)
    const leave = async () => {
      const left = await leaveHousehold(asBen)
      repeated = left.repeated
    }

    assert.deepEqual(await inOrder(leave, remove), [null, NO_MEMBER])
    assert.isFalse(repeated)
    await joinHousehold(household.id, ben)
    assert.deepEqual(await inOrder(remove, leave), [null, null])
    assert.isTrue(repeated)
    assert.isFalse(await isCurrent(asBen))
  })

  test('removals of two people', async ({ assert }) => {
    const { ben, cat, asAnn, asBen, asCat } = home

    const results = await inOrder(
      () => removeMember(ben.id, asAnn),
      () => removeMember(cat.id, asAnn)
    )

    assert.deepEqual(results, [null, null])
    assert.deepEqual([await isCurrent(asBen), await isCurrent(asCat)], [false, false])
  })

  test('passing on to someone who leaves', async ({ assert }) => {
    const { ann, ben, household, asAnn, asBen } = home
    const passOn = () => passOnHousehold(ben.id, asAnn)
    const leave = () => leaveHousehold(asBen)

    assert.deepEqual(await inOrder(leave, passOn), [null, NO_MEMBER])
    assert.equal(await ownerId(), ann.id)
    await joinHousehold(household.id, ben)
    const [passed, left] = await inOrder(passOn, leave)
    assert.isNull(passed)
    assert.match(left!, OWNER_STAYS)
    assert.equal(await ownerId(), ben.id)
    assert.isTrue(await isCurrent(asBen))
  })

  test('passing on to someone who is being removed', async ({ assert }) => {
    const { ben, household, asAnn, asBen } = home
    const passOn = () => passOnHousehold(ben.id, asAnn)
    const remove = () => removeMember(ben.id, asAnn)

    assert.deepEqual(await inOrder(remove, passOn), [null, NO_MEMBER])
    await joinHousehold(household.id, ben)
    const [passed, removed] = await inOrder(passOn, remove)
    assert.isNull(passed)
    assert.match(removed!, NOT_OWNER)
    assert.isTrue(await isCurrent(asBen))
  })

  test('passing on to two people', async ({ assert }) => {
    const { ben, cat, asAnn } = home
    const [first, second] = await inOrder(
      () => passOnHousehold(ben.id, asAnn),
      () => passOnHousehold(cat.id, asAnn)
    )

    assert.isNull(first)
    assert.match(second!, NOT_OWNER)
    assert.equal(await ownerId(), ben.id)
  })

  test('passing on while the owner invites', async ({ assert }) => {
    const { ann, ben, asAnn, asBen } = home
    const now = Promise.resolve()
    const inviters = async () => {
      const rows = await Invitation.query().orderBy('id')
      return rows.map(({ invitedBy }) => invitedBy)
    }

    const early = await inOrder(
      () => invite('early@example.com', asAnn, IP, now),
      () => passOnHousehold(ben.id, asAnn)
    )
    assert.deepEqual(early, [null, null])
    assert.deepEqual(await inviters(), [ben.id])
    const row = await Invitation.firstOrFail()

    const [passed, ...late] = await inOrder(
      () => passOnHousehold(ann.id, asBen),
      () => invite('late@example.com', asBen, IP, now),
      () => resendInvitation(row.id, asBen, IP, now)
    )
    const [back, cancelled] = await inOrder(
      () => passOnHousehold(ben.id, asAnn),
      () => cancelInvitation(row.id, asAnn)
    )
    assert.deepEqual([passed, back], [null, null])
    for (const message of [...late, cancelled]) assert.match(message!, NOT_OWNER)
    assert.deepEqual(await inviters(), [ben.id])
  })

  test('passing on while an invitation is accepted', async ({ assert }) => {
    const { ann, ben, asAnn, asBen, household } = home
    const [first, second] = [
      await createPerson({ household: null, email: 'first@example.com' }),
      await createPerson({ household: null, email: 'second@example.com' }),
    ]
    const accept = async (person: typeof first) => {
      const row = await inviteTo(await household.refresh(), person.email)
      return { row, run: () => answerInvitation(row.id, 'accepted', person) }
    }
    const toldOf = async ({ id }: Invitation) => {
      const rows = await NotificationRecipient.query().whereHas('notification', (alert) =>
        alert.where({ invitationId: id, kind: 'invite_accepted' })
      )
      return rows.map(({ userId }) => userId)
    }

    const early = await accept(first)
    assert.deepEqual(await inOrder(early.run, () => passOnHousehold(ben.id, asAnn)), [null, null])
    assert.deepEqual(await toldOf(early.row), [ann.id])

    const late = await accept(second)
    assert.deepEqual(await inOrder(() => passOnHousehold(ann.id, asBen), late.run), [null, null])
    assert.deepEqual(await toldOf(late.row), [ann.id])
    for (const person of [first, second]) {
      assert.isTrue(await isCurrent(memberIn(person, household)))
    }
  })

  test('someone leaves two households', async ({ assert }) => {
    const { ben, benBank, annBank, ann, asBen } = home
    const { household: office } = await createOtherHousehold('Office')
    for (const person of [ann, ben]) await enter(person, office)
    const there = memberIn(ben, office)
    const works = [() => leaveHousehold(asBen), () => leaveHousehold(there)]

    for (const [first, second] of [works, works.toReversed()]) {
      for (const { householdId } of [asBen, there]) await joinHousehold(householdId, ben)
      // Both have their household by then, and wait for the accounts
      const client = await db.transaction()
      try {
        const ids = [benBank.id, annBank.id]
        await client.from('accounts').whereIn('id', ids).orderBy('id').forUpdate().select('id')
        const running = [first()]
        await waitForLocks(1)
        running.push(second())
        await waitForLocks(2)
        await client.commit()
        assert.deepEqual(await messages(running), [null, null])
      } finally {
        if (!client.isCompleted) await client.rollback()
      }
      assert.deepEqual([await isCurrent(asBen), await isCurrent(there)], [false, false])
      await ben.refresh()
      assert.isNull(ben.currentHouseholdId)
    }
  })

  test('someone creates or opens a household while they leave', async ({ assert }) => {
    const { ben, household, asBen } = home
    const leave = () => leaveHousehold(asBen)
    const create = () => createHousehold({ name: 'New' }, ben)
    const open = () => switchHousehold(household.id, ben)
    /** All of these wait for the person, whom nobody else locks first */
    const inOrderOfPerson = async (...work: Work[]) => {
      await joinHousehold(household.id, ben)
      const client = await db.transaction()
      try {
        await client.from('users').where('id', ben.id).forUpdate().select('id')
        const running: Promise<unknown>[] = []
        for (const start of work) {
          running.push(start())
          running.at(-1)!.catch(() => {})
          await waitForLocks(running.length)
        }
        await client.commit()
        return await messages(running)
      } finally {
        if (!client.isCompleted) await client.rollback()
      }
    }
    const openNow = async () => {
      await ben.refresh()
      return ben.currentHouseholdId
    }

    assert.deepEqual(await inOrderOfPerson(leave, open), [
      null,
      'You do not belong to this household',
    ])
    assert.isNull(await openNow())
    assert.deepEqual(await inOrderOfPerson(open, leave), [null, null])
    assert.isNull(await openNow())
    for (const work of [
      [leave, create],
      [create, leave],
    ]) {
      assert.deepEqual(await inOrderOfPerson(...work), [null, null])
      const newest = await Household.query().orderBy('id', 'desc').firstOrFail()
      assert.equal(await openNow(), newest.id)
    }
    assert.isFalse(await isCurrent(asBen))
  })

  /** In no order at all, to find a pair of locks that nobody thought of */
  test('everything together blocks nobody for good', async ({ assert }) => {
    const { ann, ben, cat, asAnn, asBen, asCat, household, annBank, benBank, food } = home
    const { household: office, owner: boss } = await createOtherHousehold('Office')
    await enter(ben, office)
    const guest = await createPerson({ household: null, email: 'guest@example.com' })

    for (let round = 0; round < 8; round++) {
      for (const person of [ben, cat]) await joinHousehold(household.id, person)
      await joinHousehold(office.id, ben)
      await household.refresh()
      // Two who answer each other, while one of the households is passed on
      const [toGuest, toBoss] = await Promise.all([
        inviteTo(household, `guest${round}@example.com`),
        inviteTo(household, `boss${round}@example.com`),
      ])
      await guest.merge({ email: toGuest.email }).save()
      await boss.merge({ email: toBoss.email }).save()
      const owner = { id: household.ownerId, householdId: household.id }
      const next = [ann, ben, cat].find(({ id }) => id !== owner.id)!

      const work: Work[] = [
        () => passOnHousehold(next.id, owner),
        () => answerInvitation(toGuest.id, 'accepted', guest),
        () => answerInvitation(toBoss.id, 'declined', boss),
        () => invite(`new${round}@example.com`, owner, IP, Promise.resolve()),
        () => removeMember(cat.id, asAnn),
        () => leaveHousehold(asBen),
        () => leaveHousehold(asCat),
        () => leaveHousehold(memberIn(ben, office)),
        () => createEntry(spend(benBank, food, 5, cat.id), asAnn),
        () => createEntry(spend(annBank, food, 5, ben.id), asBen),
        () => switchHousehold(household.id, cat),
      ]
      // Another order each time
      const shift = (round * 4) % work.length
      const mixed = [...work.slice(shift), ...work.slice(0, shift)]
      const said = await messages(mixed.map((start) => start()))
      assert.lengthOf(said, work.length)

      await household.refresh()
      const ownerNow = { id: household.ownerId, householdId: household.id }
      assert.isTrue(await isCurrent(ownerNow))
      const unanswered = await Invitation.query()
        .where('householdId', household.id)
        .whereNull('outcome')
      for (const { invitedBy } of unanswered) assert.equal(invitedBy, household.ownerId)
      await invitationsSettled()
      await limiter.clear(['memory'])
    }
  })
})
