import User from '#models/user'
import Account from '#models/account'
import Invitation from '#models/invitation'
import HouseholdMember from '#models/household_member'
import type Household from '#models/household'
import { inspect } from 'node:util'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { plainAddress } from '#mails/invitation_mail'
import { hashToken, issueToken, ownerOfToken } from '#services/auth/email_token_service'
import { joinHousehold } from '#services/households/household_service'
import {
  answerInvitation,
  cancelInvitation,
  invitationOfLink,
  invitationsFor,
  invitationsOf,
  invite,
  INVITE_MAILS_PER_EMAIL_DAY,
  INVITE_MAILS_PER_EMAIL_WEEK,
  INVITES_PER_HOUSEHOLD,
  INVITES_PER_INVITER_AND_EMAIL,
  INVITES_PER_INVITER_DAY,
  INVITES_PER_INVITER_HOUR,
  INVITES_PER_IP,
  provesAddress,
  resendInvitation,
  statusOf,
} from '#services/households/invitation_service'
import { visibleBindings } from '#utils/query_log'
import { createOtherHousehold, createPerson, removePeople } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, IP, memberIn, ownerOf } from '#tests/helpers/invitations'
import { waitForLocks } from '#tests/helpers/ledger'
import { forgetMails, invitationLinks, invitationMails } from '#tests/helpers/mail'

const email = 'guest@example.com'
const MISSING = 'This invitation does not exist'

const answered = Promise.resolve()
const guest = (fields: Parameters<typeof createPerson>[0] = {}) =>
  createPerson({ email, household: null, ...fields })
const renew = (household: Household, id: number, ip = IP) =>
  resendInvitation(id, ownerOf(household), ip, answered)
const reload = ({ id }: { id: number }) => Invitation.findOrFail(id)
const status = async (invitation: Invitation) => statusOf(await reload(invitation))
const isMember = async ({ id: userId }: User, { id: householdId }: Household) => {
  const rows = await HouseholdMember.query().where({ userId, householdId })
  return rows.length === 1
}
const stored = async (invitation: Invitation) => {
  const row = await reload(invitation)
  return row.toJSON()
}
const hashOf = async (invitation: Invitation) => {
  const { hash } = await reload(invitation)
  return hash
}
const closedAt = async (invitation: Invitation) => {
  const row = await reload(invitation)
  return row.closedAt!.toMillis()
}
const mailCount = async (address: string) => {
  const mails = await invitationMails(address)
  return mails.length
}
const expire = ({ id }: Invitation) =>
  Invitation.query()
    .where('id', id)
    .update({ expiresAt: DateTime.now().minus({ second: 1 }) })
const isVerified = async ({ id }: User) => {
  const { emailVerifiedAt } = await User.findOrFail(id)
  return emailVerifiedAt !== null
}

const startAfresh = () => {
  forgetMails()
  return limiter.clear(['memory'])
}

test.group('Inviting', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.setup(() => () => invitationsSettled())

  test('stores a hash, who invited, and when it ends', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold()
    const row = await inviteTo(household, email)

    const [link] = await invitationLinks(email)
    const token = new URLSearchParams(link.split('?')[1]).get('token')!
    assert.equal(Buffer.from(token, 'base64url').length, 32)
    assert.equal(row.hash, hashToken(token))
    const saved = await reload(row)
    assert.notInclude(JSON.stringify(saved), token)
    assert.equal(saved.invitedBy, owner.id)
    assert.approximately(saved.expiresAt.diff(DateTime.now(), 'days').days, 7, 0.01)
  })

  test('refuses someone who is in the household, oneself included', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold()
    const member = await createPerson({ household })

    for (const { email: taken } of [owner, member]) {
      await assert.rejects(
        () => inviteTo(household, taken),
        'This person is already in this household'
      )
    }
    assert.lengthOf(await Invitation.all(), 0)
  })

  test('refuses an address that is invited, and renews one that is too old', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const first = await inviteTo(household, email)

    await assert.rejects(() => inviteTo(household, email), /This person is already invited/)
    assert.lengthOf(await invitationMails(email), 1)

    await expire(first)
    assert.equal(await status(first), 'expired')
    const second = await inviteTo(household, email)
    assert.equal(second.id, first.id)
    assert.notEqual(second.hash, first.$original.hash)
    assert.equal(await status(first), 'open')
    assert.lengthOf(await invitationMails(email), 2)
  })

  test('can be done again after it was declined or cancelled', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const person = await guest()

    const declined = await inviteTo(household, email)
    await answerInvitation(declined.id, 'declined', person)
    const cancelled = await inviteTo(household, email)
    await cancelInvitation(cancelled.id, ownerOf(household))
    const last = await inviteTo(household, email)

    assert.equal(await status(declined), 'declined')
    assert.equal(await status(cancelled), 'cancelled')
    // The list has the latest of each address
    const listed = await invitationsOf(ownerOf(household))
    assert.deepEqual(
      listed!.map(({ id }) => id),
      [last.id]
    )
  })

  test('is for the owner only, as are the list and the buttons', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    const member = memberIn(await createPerson({ household }), household)

    const refusal = /Only the owner of this household/
    await assert.rejects(() => invite('new@example.com', member, IP, answered), refusal)
    await assert.rejects(() => resendInvitation(row.id, member, IP, answered), refusal)
    await assert.rejects(() => cancelInvitation(row.id, member), refusal)
    assert.isNull(await invitationsOf(member))
    assert.equal(await hashOf(row), row.hash)
    assert.lengthOf(await Invitation.all(), 1)
  })

  test('knows no invitation of another household', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const { household: other } = await createOtherHousehold('Another')
    const row = await inviteTo(household, email)

    for (const id of [row.id, 2_147_483_647, 99_999_999_999, Number.NaN]) {
      await assert.rejects(() => renew(other, id), MISSING)
      await assert.rejects(() => cancelInvitation(id, ownerOf(other)), MISSING)
    }
    assert.equal(await hashOf(row), row.hash)
    assert.deepEqual(await invitationsOf(ownerOf(other)), [])
  })

  test('again makes a new link and starts the days again', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    const before = row.hash
    await expire(row)

    await renew(household, row.id)
    await invitationsSettled()

    const after = await reload(row)
    assert.isNull(await invitationOfLink(before))
    assert.approximately(after.expiresAt.diff(DateTime.now(), 'days').days, 7, 0.01)
    const links = await invitationLinks(email)
    assert.lengthOf(links, 2)
    assert.equal(after.hash, hashToken(links[1].split('token=')[1]))
  })

  test('again is refused once it is over, and so is cancelling an answer', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const person = await guest()
    const row = await inviteTo(household, email)
    await cancelInvitation(row.id, ownerOf(household))
    const at = await closedAt(row)

    await assert.rejects(() => renew(household, row.id), 'This invitation was cancelled')
    await cancelInvitation(row.id, ownerOf(household))
    assert.equal(await closedAt(row), at)

    const next = await inviteTo(household, email)
    await answerInvitation(next.id, 'accepted', person)
    const refusal = 'This invitation was accepted already'
    await assert.rejects(() => cancelInvitation(next.id, ownerOf(household)), refusal)
    await assert.rejects(() => renew(household, next.id), refusal)
  })

  test('sends no mail once it was cancelled or replaced', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    let finish!: () => void
    const later = new Promise<void>((resolve) => (finish = resolve))

    const first = await invite(email, ownerOf(household), IP, later)
    await cancelInvitation(first.id, ownerOf(household))
    const second = await invite(email, ownerOf(household), IP, later)
    await resendInvitation(second.id, ownerOf(household), IP, later)
    finish()

    assert.lengthOf(await invitationMails(email), 1)
  })

  test('is hidden in the query log', async ({ assert, cleanup }) => {
    const queries: { sql: string; bindings: unknown[] }[] = []
    const client = db.connection().getWriteClient()
    const keep = (query: (typeof queries)[number]) => queries.push(query)
    client.on('query', keep)
    cleanup(() => void client.removeListener('query', keep))
    const { household } = await createOtherHousehold()

    const { hash } = await inviteTo(household, email)
    await invitationOfLink(hash)

    const secret = queries.filter(({ bindings }) => bindings?.includes(hash))
    assert.isAtLeast(secret.length, 3)
    for (const query of secret) assert.equal(visibleBindings(query), '[hidden]')
  })
})

test.group('Invitation limits', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.teardown(async () => {
    await invitationsSettled()
    await limiter.clear(['memory'])
  })

  const TOO_MANY = /Too many requests/i

  /** Invites new addresses until it is refused, each time from another network if asked */
  async function countUntilRefused(households: Household[], ipOf: (index: number) => string) {
    for (let index = 0; index < 100; index++) {
      try {
        await inviteTo(
          households[index % households.length],
          `guest${index}@example.com`,
          ipOf(index)
        )
      } catch (error) {
        if (TOO_MANY.test(String(error))) return index
        throw error
      }
    }
    return Infinity
  }

  test('stop one person from sending many mails to one address', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    for (let sent = 1; sent < INVITES_PER_INVITER_AND_EMAIL; sent++) await renew(household, row.id)
    const { hash } = await reload(row)

    await assert.rejects(() => renew(household, row.id), TOO_MANY)
    // Nor by starting over
    await cancelInvitation(row.id, ownerOf(household))
    await assert.rejects(() => inviteTo(household, email), TOO_MANY)

    assert.equal(await hashOf(row), hash)
    assert.lengthOf(await Invitation.all(), 1)
    assert.isAtMost(await mailCount(email), INVITES_PER_INVITER_AND_EMAIL)
    // Others can still be invited
    await inviteTo(household, 'other@example.com')
  })

  test('count what one person sends in an hour', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const ipOf = (index: number) => `203.0.113.${index}`
    assert.equal(await countUntilRefused([household], ipOf), INVITES_PER_INVITER_HOUR)
  })

  test('count what one network sends', async ({ assert }) => {
    const households: Household[] = []
    for (let i = 0; i < 4; i++) {
      const { household } = await createOtherHousehold(`No ${i}`)
      households.push(household)
    }

    const ipOf = (index: number) => `2001:db8:1:2::${index + 1}`
    assert.equal(await countUntilRefused(households, ipOf), INVITES_PER_IP)
  })

  test('count per household and per day', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const { household: second } = await createOtherHousehold('Second')
    // The hour of the inviter would stop it before, so that one is let go
    const letGo = async (index: number) => {
      await limiter
        .use({ requests: INVITES_PER_INVITER_HOUR, duration: '1 hour' })
        .delete(`invite_hour:${household.ownerId}`)
      return `198.51.100.${index}`
    }
    let sent = 0
    for (; sent < 50; sent++) {
      const ip = await letGo(sent)
      try {
        await inviteTo(household, `guest${sent}@example.com`, ip)
      } catch (error) {
        assert.match(String(error), TOO_MANY)
        break
      }
    }
    assert.equal(sent, INVITES_PER_HOUSEHOLD)

    // The day of the inviter goes over all their households
    await second.merge({ ownerId: household.ownerId }).save()
    await HouseholdMember.create({ householdId: second.id, userId: household.ownerId })
    for (; sent < 50; sent++) {
      const ip = await letGo(sent)
      try {
        await inviteTo(second, `guest${sent}@example.com`, ip)
      } catch (error) {
        assert.match(String(error), TOO_MANY)
        break
      }
    }
    assert.equal(sent, INVITES_PER_INVITER_DAY)
  }).timeout(10_000)

  test('leave out mails to an address that many invite, without a word', async ({
    assert,
    cleanup,
  }) => {
    const lines: unknown[] = []
    const { info } = logger
    logger.info = ((...line: unknown[]) => void lines.push(line)) as typeof info
    cleanup(() => void (logger.info = info))

    for (let i = 0; i < INVITE_MAILS_PER_EMAIL_DAY + 2; i++) {
      const { household } = await createOtherHousehold(`No ${i}`)
      // Resolves like any other
      const row = await inviteTo(household, email, `203.0.113.${i}`)
      assert.equal(await status(row), 'open')
    }

    assert.lengthOf(await invitationMails(email), INVITE_MAILS_PER_EMAIL_DAY)
    assert.lengthOf(lines, 2)
    assert.notInclude(inspect(lines, { depth: 10 }), 'example.com')
    assert.isAbove(INVITE_MAILS_PER_EMAIL_WEEK, INVITE_MAILS_PER_EMAIL_DAY)
    // One inviter never reaches it alone, or the silence would hide their own doing
    assert.isBelow(INVITES_PER_INVITER_AND_EMAIL, INVITE_MAILS_PER_EMAIL_DAY)
  })

  test('refused invitations are not counted', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    await inviteTo(household, email)
    for (let i = 0; i < INVITES_PER_INVITER_HOUR + 2; i++) {
      await assert.rejects(() => inviteTo(household, email), /already invited/)
    }
    await inviteTo(household, 'other@example.com')
  })
})

test.group('The mail of an invitation', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.setup(() => () => invitationsSettled())

  const linksIn = (part: string) => part.match(/(https?:\/\/|www\.)[^\s"<]+/gi) ?? []

  test('has two parts, our own links, and says that it can be ignored', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Family')
    await inviteTo(household, email)

    const [message, ...others] = await invitationMails(email)
    assert.lengthOf(others, 0)
    assert.deepEqual(message.to, [email])
    assert.deepEqual(Object.keys(message.headers!), ['Auto-Submitted'])
    for (const part of [message.text, message.html].map(String)) {
      const links = linksIn(part)
      assert.isAbove(links.length, 1)
      for (const link of links) assert.isTrue(link.startsWith('https://meowth.example.com/'), link)
      const words = part.replace(/\s+/g, ' ')
      assert.include(words, `${owner.email} invites you`)
      assert.include(words, 'can be answered for 7 days')
      assert.include(words, 'ignore this mail')
    }
  })

  test('has no name that anyone typed, which could carry a link', async ({ assert }) => {
    const bad = 'You won! evil.test <a href="https://evil.example">x</a>\r\nBcc: b@example.com'
    const { household, owner } = await createOtherHousehold(bad)
    await owner.merge({ fullName: bad }).save()
    await inviteTo(household, email)

    const [message] = await invitationMails(email)
    const all = JSON.stringify(message)
    for (const typed of ['evil', 'You won', 'Bcc', 'b@example.com']) assert.notInclude(all, typed)
  })

  test('leaves out an address of the inviter that is no plain one', async ({ assert }) => {
    for (const plain of ['a.b+c_d-1@mail.example.com', 'x@y.co']) {
      assert.equal(plainAddress(plain), plain)
    }
    const odd = [
      'evil.example/win@evil.example',
      'www.evil.example@evil.example',
      "o'neil&sons@example.com",
      'https:@evil.example',
      'вы-выиграли@evil.example',
      `${'you-won-a-prize-'.repeat(3)}call@evil.example.com`,
      '"hello there"@evil.example',
    ]
    for (const address of odd) assert.isNull(plainAddress(address), address)

    const { household, owner } = await createOtherHousehold()
    await owner.merge({ email: odd[0] }).save()
    await inviteTo(household, email)
    const [message] = await invitationMails(email)
    assert.include(String(message.text), 'Someone invites you')
    assert.notInclude(JSON.stringify(message), 'evil')
  })
})

test.group('Answering an invitation', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.setup(() => () => invitationsSettled())

  test('accepts, opens the household and gives a first cash account', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    const person = await guest()

    const { repeated } = await answerInvitation(row.id, 'accepted', person)

    assert.isFalse(repeated)
    await person.refresh()
    assert.equal(person.currentHouseholdId, household.id)
    assert.isTrue(await isMember(person, household))
    assert.lengthOf(await Account.query().where('userId', person.id), 1)
    const closed = await reload(row)
    assert.equal(closed.outcome, 'accepted')
    assert.isNotNull(closed.closedAt)
  })

  test('works for a member of another household, who gets no second cash account', async ({
    assert,
  }) => {
    const { household } = await createOtherHousehold()
    const { household: home, owner: person } = await createOtherHousehold('Home')
    const row = await inviteTo(household, person.email)

    // As their first household gave it
    await Account.create({ name: 'Cash', type: 'cash', userId: person.id })
    await answerInvitation(row.id, 'accepted', person)

    assert.isTrue(await isMember(person, home))
    assert.isTrue(await isMember(person, household))
    assert.lengthOf(await Account.query().where('userId', person.id), 1)
  })

  test('again with the same answer changes nothing, and another is refused', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const { household: home, owner: person } = await createOtherHousehold('Home')
    for (const [answer, other] of [
      ['declined', 'accepted'],
      ['accepted', 'declined'],
    ] as const) {
      const row = await inviteTo(household, person.email)
      await answerInvitation(row.id, answer, person)
      await User.query().where('id', person.id).update({ currentHouseholdId: home.id })
      const before = await stored(row)

      const { repeated } = await answerInvitation(row.id, answer, person)
      assert.isTrue(repeated)
      await assert.rejects(
        () => answerInvitation(row.id, other, person),
        `This invitation was ${answer} already`
      )
      assert.deepEqual(await stored(row), before)
      assert.equal(await isMember(person, household), answer === 'accepted')
      await person.refresh()
      assert.equal(person.currentHouseholdId, home.id)
    }
  })

  test('is refused when it is too old or cancelled', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const person = await guest()
    const row = await inviteTo(household, email)

    await expire(row)
    assert.lengthOf(await invitationsFor(person), 0)
    for (const answer of ['accepted', 'declined'] as const) {
      await assert.rejects(() => answerInvitation(row.id, answer, person), /is too old/)
    }
    await cancelInvitation(row.id, ownerOf(household))
    await assert.rejects(() => answerInvitation(row.id, 'accepted', person), /was cancelled/)
    assert.isFalse(await isMember(person, household))
  })

  test('is only for the invited address, also with its link', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    const verified = await guest({ email: 'other@example.com' })
    const waiting = await guest({ email: 'waiting@example.com', emailVerifiedAt: null })

    for (const person of [verified, waiting, owner]) {
      for (const id of [row.id, 2_147_483_647, 99_999_999_999]) {
        for (const link of [null, row.hash]) {
          await assert.rejects(() => answerInvitation(id, 'accepted', person, link), MISSING)
        }
      }
      assert.lengthOf(await invitationsFor(person), 0)
    }
    assert.isFalse(await isVerified(waiting))
    assert.equal(await status(row), 'open')
  })

  test('needs a confirmed address or the link, which confirms it', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const { household: second } = await createOtherHousehold('Second')
    const row = await inviteTo(household, email)
    const other = await inviteTo(second, email)
    const stranger = await guest({ emailVerifiedAt: null })
    const { token } = await issueToken(stranger, 'verify_email', 24)

    assert.lengthOf(await invitationsFor(stranger), 0)
    for (const link of [null, '', 'made-up', other.hash, hashToken('')]) {
      await assert.rejects(() => answerInvitation(row.id, 'accepted', stranger, link), MISSING)
      await assert.rejects(() => answerInvitation(row.id, 'declined', stranger, link), MISSING)
    }
    assert.isFalse(await isVerified(stranger))

    await answerInvitation(row.id, 'accepted', stranger, row.hash)
    assert.isTrue(await isVerified(stranger))
    assert.isTrue(await isMember(stranger, household))
    // The link that would have confirmed it is over too
    assert.isNull(await ownerOfToken(hashToken(token), 'verify_email'))
    assert.lengthOf(await invitationsFor(await User.findOrFail(stranger.id)), 1)
  })

  test('confirms nothing with the link of one that is over', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    const person = await guest({ emailVerifiedAt: null })
    assert.isTrue(await provesAddress(row.hash, email))
    assert.isFalse(await provesAddress(row.hash, 'other@example.com'))
    assert.isFalse(await provesAddress(null, email))

    await expire(row)
    assert.isFalse(await provesAddress(row.hash, email))
    await assert.rejects(() => answerInvitation(row.id, 'accepted', person, row.hash), /too old/)
    await cancelInvitation(row.id, ownerOf(household))
    assert.isFalse(await provesAddress(row.hash, email))
    await assert.rejects(() => answerInvitation(row.id, 'declined', person, row.hash), /cancelled/)

    assert.isFalse(await isVerified(person))
  })

  test('stays consistent for someone who became a member meanwhile', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const person = await guest()
    const row = await inviteTo(household, email)
    await joinHousehold(household.id, person)

    await assert.rejects(() => renew(household, row.id), /already in this household/)
    await assert.rejects(() => inviteTo(household, email), /already in this household/)
    await answerInvitation(row.id, 'accepted', person)

    assert.equal(await status(row), 'accepted')
    assert.isTrue(await isMember(person, household))
    assert.lengthOf(await Account.query().where('userId', person.id), 1)
  })
})

/** These commit, as two transactions at once need two connections */
test.group('Invitations, two at once', (group) => {
  group.each.setup(() => startAfresh())
  group.each.setup(() => () => invitationsSettled())

  /** An invited person, and everyone to remove afterwards */
  async function setUp(cleanup: (undo: () => Promise<void>) => void) {
    const { household, owner } = await createOtherHousehold()
    const person = await guest()
    cleanup(async () => {
      await invitationsSettled()
      await Account.query().where('userId', person.id).delete()
      await removePeople(owner.id, person.id)
    })
    return { household, person, row: await inviteTo(household, email) }
  }

  const outcomes = async (...work: Promise<unknown>[]) => {
    const settled = await Promise.allSettled(work)
    for (const one of settled) {
      // Never a deadlock, or anything else that only the database refuses
      if (one.status === 'rejected' && one.reason.name !== 'InvitationException') throw one.reason
    }
    return settled.map((one) => one.status === 'fulfilled')
  }

  test('accepting and declining: exactly one wins', async ({ assert, cleanup }) => {
    const { household, person, row } = await setUp(cleanup)

    const results = await outcomes(
      answerInvitation(row.id, 'accepted', person),
      answerInvitation(row.id, 'declined', person)
    )

    assert.sameMembers(results, [true, false])
    assert.equal(await status(row), results[0] ? 'accepted' : 'declined')
    assert.equal(await isMember(person, household), results[0])
  })

  test('accepting twice joins once', async ({ assert, cleanup }) => {
    const { person, row } = await setUp(cleanup)

    const results = await Promise.all(
      [1, 2, 3].map(() => answerInvitation(row.id, 'accepted', person))
    )

    assert.sameMembers(
      results.map(({ repeated }) => repeated),
      [false, true, true]
    )
    assert.lengthOf(await HouseholdMember.query().where('userId', person.id), 1)
    assert.lengthOf(await Account.query().where('userId', person.id), 1)
  })

  /** Holds the invitation until all of these surely wait for it, in this order */
  async function queued({ id }: Invitation, ...work: (() => Promise<unknown>)[]) {
    const client = await db.transaction()
    await client.from('invitations').where('id', id).forUpdate().select('id')
    const running: Promise<unknown>[] = []
    for (const start of work) {
      running.push(start())
      await waitForLocks(running.length)
    }
    const results = outcomes(...running)
    await client.commit()

    return results
  }

  test('accepting and cancelling: whoever is first wins', async ({ assert, cleanup }) => {
    const { household, person, row } = await setUp(cleanup)
    const accept = (one: Invitation) => () => answerInvitation(one.id, 'accepted', person)
    const cancel = (one: Invitation) => () => cancelInvitation(one.id, ownerOf(household))

    assert.deepEqual(await queued(row, cancel(row), accept(row)), [true, false])
    assert.equal(await status(row), 'cancelled')
    assert.isFalse(await isMember(person, household))

    const next = await inviteTo(household, email)
    assert.deepEqual(await queued(next, accept(next), cancel(next)), [true, false])
    assert.equal(await status(next), 'accepted')
    assert.isTrue(await isMember(person, household))
  })

  test('accepting while the owner invites again leaves no open one', async ({
    assert,
    cleanup,
  }) => {
    const { household, person, row } = await setUp(cleanup)

    const results = await queued(
      row,
      () => answerInvitation(row.id, 'accepted', person),
      () => invite(email, ownerOf(household), IP, answered)
    )

    assert.deepEqual(results, [true, false])
    assert.lengthOf(await Invitation.query().where({ householdId: household.id }), 1)
  })

  test('accepting, sending again and inviting: they are a member, once', async ({
    assert,
    cleanup,
  }) => {
    const { household, person, row } = await setUp(cleanup)

    const [accepted] = await outcomes(
      answerInvitation(row.id, 'accepted', person),
      renew(household, row.id),
      invite(email, ownerOf(household), IP, answered),
      invite(email, ownerOf(household), IP, answered)
    )

    assert.isTrue(accepted)
    assert.equal(await status(row), 'accepted')
    assert.isTrue(await isMember(person, household))
    assert.lengthOf(await Invitation.query().where({ householdId: household.id }), 1)
  })

  test('inviting one address leaves one invitation', async ({ assert, cleanup }) => {
    const { household } = await setUp(cleanup)
    const address = 'new@example.com'

    const results = await outcomes(
      ...[1, 2, 3].map(() => invite(address, ownerOf(household), IP, answered))
    )

    assert.sameMembers(results, [true, false, false])
    assert.lengthOf(await Invitation.query().where({ email: address }), 1)
    assert.lengthOf(await invitationMails(address), 1)
  })
})

test.group('The table of invitations', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('refuses what the service must never write', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold()
    const stranger = await createPerson({ household: null })
    const add = (fields: object = {}) =>
      db.transaction((client) =>
        client.table('invitations').insert({
          household_id: household.id,
          email,
          hash: String(Math.random()),
          invited_by: owner.id,
          expires_at: new Date(0),
          created_at: new Date(),
          updated_at: new Date(),
          ...fields,
        })
      )

    await add({ outcome: 'declined', closed_at: new Date() })
    await add({ hash: 'taken' })
    await assert.rejects(() => add(), /invitations_open_unique/)
    await add({ outcome: 'cancelled', closed_at: new Date() })
    const other = { email: 'other@example.com' }
    await assert.rejects(() => add({ ...other, hash: 'taken' }), /invitations_hash_unique/)
    await assert.rejects(
      () => add({ ...other, outcome: 'lost', closed_at: new Date() }),
      /invitations_outcome_check/
    )
    await assert.rejects(
      () => add({ ...other, outcome: 'accepted' }),
      /invitations_closed_at_check/
    )
    await assert.rejects(
      () => add({ ...other, closed_at: new Date() }),
      /invitations_closed_at_check/
    )
    await assert.rejects(
      () => add({ ...other, invited_by: stranger.id }),
      /invitations_inviter_foreign/
    )
  })
})
