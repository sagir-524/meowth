import User from '#models/user'
import Invitation from '#models/invitation'
import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import PushDelivery from '#models/push_delivery'
import type Household from '#models/household'
import { inspect } from 'node:util'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import limiter from '@adonisjs/limiter/services/main'
import transmit from '@adonisjs/transmit/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { saveAlert } from '#services/alerts/alert_delivery_service'
import { alertTitle, type AlertMessage } from '#services/alerts/alert_text'
import { hashToken, issueToken } from '#services/auth/email_token_service'
import { verifyEmail } from '#services/auth/email_verification_service'
import {
  INVITED_PER_DAY,
  INVITED_PER_WEEK,
  notifyInvited,
  sweepInvitations,
} from '#services/alerts/invitation_alert_service'
import {
  answerInvitation,
  cancelInvitation,
  resendInvitation,
  statusOf,
} from '#services/households/invitation_service'
import { listNotifications, unreadCount } from '#services/alerts/notification_service'
import { resetPasswordWithLink } from '#services/auth/password_reset_service'
import { pushesSettled, sweepPushes } from '#services/alerts/push_delivery_service'
import { createUser } from '#services/auth/user_account_service'
import { registerUser } from '#services/workflows/registration_service'
import { createOtherHousehold, createPerson, enter, removePeople } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, IP, ownerOf } from '#tests/helpers/invitations'
import { waitForLocks } from '#tests/helpers/ledger'
import { forgetMails, invitationMails } from '#tests/helpers/mail'
import { fakePushService } from '#tests/helpers/push'

type Group = Parameters<Parameters<typeof test.group>[1]>[0]

const email = 'guest@example.com'
const secret = 'kettle-Moss-4417'
const passwords = { password: secret, passwordConfirmation: secret }

const guest = (fields: Parameters<typeof createPerson>[0] = {}) =>
  createPerson({ email, household: null, ...fields })
const change = ({ id }: Invitation, fields: Partial<Invitation>) =>
  Invitation.query().where('id', id).update(fields)
const expire = (invitation: Invitation) =>
  change(invitation, { expiresAt: DateTime.now().minus({ second: 1 }) })
const renew = (household: Household, { id }: Invitation) =>
  resendInvitation(id, ownerOf(household), IP, Promise.resolve())
const kindsFor = async (user: User) => {
  const { items } = await listNotifications(user)
  return items.map(({ notification }) => notification.kind)
}
/** Of which invitations someone was told, oldest first */
const toldOf = async (user: User) => {
  const { items } = await listNotifications(user)
  return items
    .filter(({ notification }) => notification.kind === 'invited')
    .map(({ notification }) => notification.invitationId)
    .reverse()
}

/** What was sent live, as [person, alerts] */
let live: { channel: string; alerts: AlertMessage[] }[] = []

function prepared(group: Group) {
  group.each.setup(() => {
    live = []
    return transmit.on('broadcast', ({ channel, payload }) => {
      const { alerts } = payload as unknown as { alerts: AlertMessage[] }
      live.push({ channel, alerts })
    })
  })
  group.each.setup(() => {
    forgetMails()
    return limiter.clear(['memory'])
  })
  // Before the rollback, which would fail what still runs
  group.each.setup(() => () => invitationsSettled())
}

const titlesFor = ({ id }: User) =>
  live
    .filter(({ channel }) => channel === `alerts/${id}`)
    .flatMap(({ alerts }) => alerts.map(alertTitle))

/** Nothing about this person is stored or sent */
async function assertUntold(assert: Assert, person: User) {
  assert.deepEqual(await kindsFor(person), [])
  assert.deepEqual(titlesFor(person), [])
}

test.group('Whoever is invited', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  prepared(group)

  test('is told once, in the app, live and by push, beside the mail', async ({
    assert,
    cleanup,
  }) => {
    const service = await fakePushService(cleanup)
    const person = await guest()
    const stranger = await createPerson({ household: null })
    const [first, second, other] = [service.device(), service.device(), service.device()]
    await first.saveFor(person)
    await second.saveFor(person)
    await other.saveFor(stranger)
    const { household, owner } = await createOtherHousehold('Family')
    await owner.merge({ fullName: 'Olive' }).save()

    const row = await inviteTo(household, email)
    await invitationsSettled()

    const alert = await Notification.firstOrFail()
    assert.containsSubset(alert.toJSON(), {
      kind: 'invited',
      invitationId: row.id,
      // They do not belong to it
      householdId: null,
      householdName: 'Family',
      personName: 'Olive',
      personEmail: owner.email,
    })
    assert.deepEqual(await toldOf(person), [row.id])
    assert.equal(await unreadCount(person), 1)
    assert.deepEqual(titlesFor(person), ['Invitation to "Family"'])
    assert.lengthOf(live, 1)
    const push = {
      title: 'Invitation to "Family"',
      body: `Olive (${owner.email}) invites you to share this household.`,
      tag: `alert-${alert.id}`,
    }
    assert.deepEqual(first.messages(), [push])
    assert.deepEqual(second.messages(), [push])
    assert.lengthOf(other.requests(), 0)
    for (const one of [owner, stranger]) await assertUntold(assert, one)
    assert.lengthOf(await invitationMails(email), 1)
  })

  test('is told of nothing without a confirmed account', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const waiting = await guest({ emailVerifiedAt: null })
    await inviteTo(household, email)
    await inviteTo(household, 'nobody@example.com')
    await sweepInvitations()

    assert.lengthOf(await Notification.all(), 0)
    assert.lengthOf(live, 0)
    await assertUntold(assert, waiting)
    assert.lengthOf(await invitationMails(email), 1)
  })

  test('is not told again when it is sent again or renewed', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const person = await guest()
    const row = await inviteTo(household, email)

    await renew(household, row)
    await invitationsSettled()
    await expire(row)
    const { items: old } = await listNotifications(person)
    assert.equal(statusOf(old[0].notification.invitation), 'expired')
    const again = await inviteTo(household, email)
    await invitationsSettled()
    await sweepInvitations()

    assert.equal(again.id, row.id)
    assert.deepEqual(await toldOf(person), [row.id])
    assert.lengthOf(titlesFor(person), 1)
    // The one they have can be answered again
    const { items } = await listNotifications(person)
    assert.equal(statusOf(items[0].notification.invitation), 'open')
  })

  test('is told of a new one after a decline or a cancellation', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const person = await guest()
    const declined = await inviteTo(household, email)
    await answerInvitation(declined.id, 'declined', person)
    const cancelled = await inviteTo(household, email)
    await cancelInvitation(cancelled.id, ownerOf(household))
    const last = await inviteTo(household, email)

    assert.deepEqual(await toldOf(person), [declined.id, cancelled.id, last.id])
    // What they answered is read, by whatever way they did
    assert.equal(await unreadCount(person), 2)
  })

  test('is told by the sweep of what was missed, once', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const { household: second } = await createOtherHousehold('Second')
    // As if the server had stopped after the answer: nobody was there yet to be told
    const missed = await inviteTo(household, email)
    const over = await inviteTo(second, email)
    await cancelInvitation(over.id, ownerOf(second))
    const { household: third } = await createOtherHousehold('Third')
    await expire(await inviteTo(third, email))
    const person = await guest()

    const stop = new AbortController()
    stop.abort()
    await sweepInvitations(stop.signal)
    assert.deepEqual(await toldOf(person), [])

    await sweepInvitations()
    await sweepInvitations()
    assert.deepEqual(await toldOf(person), [missed.id])
    assert.lengthOf(titlesFor(person), 1)
  })

  test('is told by a sweep past one that fails, whose log has no values', async ({
    assert,
    cleanup,
  }) => {
    const { household } = await createOtherHousehold()
    const { household: second } = await createOtherHousehold('Second')
    const first = await inviteTo(household, 'broken@example.com')
    const next = await inviteTo(second, email)
    await guest({ email: 'broken@example.com' })
    const person = await guest()
    const lines: unknown[] = []
    const { error } = logger
    logger.error = ((...line: unknown[]) => void lines.push(line)) as typeof error
    cleanup(() => void (logger.error = error))
    // Made to fail by the database, whose error repeats the query
    Notification.before('create', (alert) => {
      if (alert.invitationId === first.id) alert.personName = 'x'.repeat(300)
    })
    cleanup(() => {
      const hooks = Notification.$hooks as unknown as { clear(event: string): void }
      hooks.clear('before:create')
    })

    await sweepInvitations()

    assert.deepEqual(await toldOf(person), [next.id])
    assert.lengthOf(lines, 1)
    const text = inspect(lines, { depth: 10 })
    assert.include(text, `invitationId: ${first.id}`)
    for (const word of ['example.com', 'xxx', 'insert']) assert.notInclude(text, word)
  })

  test('is asked for in one query when nobody is to be told', async ({ assert, cleanup }) => {
    const { household } = await createOtherHousehold()
    await guest()
    await inviteTo(household, email)
    const queries: string[] = []
    const client = db.connection().getWriteClient()
    const keep = ({ sql }: { sql: string }) => queries.push(sql)
    client.on('query', keep)
    cleanup(() => void client.removeListener('query', keep))

    await sweepInvitations()
    assert.lengthOf(queries, 1)
  })

  test('is told of only so many a day and a week, without a word to the inviters', async ({
    assert,
  }) => {
    const person = await guest()
    const rows: Invitation[] = []
    for (let i = 0; i < INVITED_PER_DAY + 2; i++) {
      const { household } = await createOtherHousehold(`No ${i}`)
      rows.push(await inviteTo(household, email, `203.0.113.${i}`))
    }
    await sweepInvitations()
    const ids = rows.map(({ id }) => id)
    assert.deepEqual(await toldOf(person), ids.slice(0, INVITED_PER_DAY))
    assert.lengthOf(titlesFor(person), INVITED_PER_DAY)
    for (const row of rows) {
      const { outcome } = await Invitation.findOrFail(row.id)
      assert.isNull(outcome)
    }

    // The others follow once there is room again, if they are still open
    const daysAgo = (days: number) =>
      Notification.query().update({ createdAt: DateTime.now().minus({ days }) })
    await daysAgo(2)
    await cancelInvitation(ids[INVITED_PER_DAY], {
      id: rows[INVITED_PER_DAY].invitedBy,
      householdId: rows[INVITED_PER_DAY].householdId,
    })
    await sweepInvitations()
    assert.deepEqual(await toldOf(person), [...ids.slice(0, INVITED_PER_DAY), ids.at(-1)!])

    // A week has its own limit
    await daysAgo(2)
    let told = INVITED_PER_DAY + 1
    for (let i = 0; i < 5; i++) {
      const { household } = await createOtherHousehold(`More ${i}`)
      await inviteTo(household, email, `198.51.100.${i}`)
      if (told < INVITED_PER_WEEK) told++
      const all = await toldOf(person)
      assert.lengthOf(all, told)
    }
    await daysAgo(8)
    await sweepInvitations()
    const all = await toldOf(person)
    assert.lengthOf(all, told + 1)
  }).timeout(10_000)
})

test.group('Whose address is confirmed', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  prepared(group)

  /** Two open invitations, and three that are over, to someone not confirmed yet */
  async function invitedTwice() {
    const homes: Household[] = []
    const rows: Invitation[] = []
    for (const name of ['One', 'Two', 'Old', 'Cancelled', 'Other']) {
      const { household } = await createOtherHousehold(name)
      homes.push(household)
      rows.push(await inviteTo(household, name === 'Other' ? 'other@example.com' : email))
    }
    await expire(rows[2])
    await cancelInvitation(rows[3].id, ownerOf(homes[3]))
    const [one, two] = rows

    return { one, two, ids: [one.id, two.id] }
  }

  test('by the link in the mail is told of all that wait', async ({ assert }) => {
    const { ids } = await invitedTwice()
    const person = await guest({ emailVerifiedAt: null })
    const { token } = await issueToken(person, 'verify_email', 24)

    assert.isFalse(await verifyEmail(person, hashToken('made up')))
    await assertUntold(assert, person)
    assert.isTrue(await verifyEmail(person, hashToken(token)))

    assert.deepEqual(await toldOf(person), ids)
    assert.lengthOf(titlesFor(person), 2)
  })

  test('by a new password is told of them, and once', async ({ assert }) => {
    const { ids } = await invitedTwice()
    const person = await guest({ emailVerifiedAt: null })
    for (let i = 0; i < 2; i++) {
      const { token } = await issueToken(person, 'reset_password', 1)
      assert.isNotNull(await resetPasswordWithLink(hashToken(token), passwords, IP))
      assert.deepEqual(await toldOf(person), ids)
    }
    assert.lengthOf(titlesFor(person), 2)
  })

  test('by registering through an invitation is told of them, but not without its link', async ({
    assert,
  }) => {
    const { one, ids } = await invitedTwice()
    const form = { fullName: 'New', ...passwords }
    const other = await registerUser({ ...form, email: 'other@example.com' }, IP, one.hash)
    assert.isNull(other.emailVerifiedAt)
    await assertUntold(assert, other)

    const person = await registerUser({ ...form, email }, IP, one.hash)

    assert.isNotNull(person.emailVerifiedAt)
    assert.deepEqual(await toldOf(person), ids)
  })

  test('by answering with the link is told of the others only', async ({ assert }) => {
    for (const answer of ['accepted', 'declined'] as const) {
      const { one, two } = await invitedTwice()
      const person = await guest({ emailVerifiedAt: null })

      await answerInvitation(one.id, answer, person, one.hash)

      assert.deepEqual(await toldOf(person), [two.id])
      assert.deepEqual(titlesFor(person), ['Invitation to "Two"'])
      await Invitation.query().delete()
      await person.merge({ email: `${answer}@example.com` }).save()
      await limiter.clear(['memory'])
    }
  })

  test('on the server is told by the sweep', async ({ assert }) => {
    const { ids } = await invitedTwice()
    const person = await createUser({ fullName: 'New', email, ...passwords })
    await sweepInvitations()
    assert.deepEqual(await toldOf(person), ids)
  })

  test('is confirmed also when telling them fails', async ({ assert, cleanup }) => {
    await invitedTwice()
    const person = await guest({ emailVerifiedAt: null })
    const { token } = await issueToken(person, 'verify_email', 24)
    const { from } = db
    db.from = () => {
      throw new Error('The database is away')
    }
    cleanup(() => void (db.from = from))

    assert.isTrue(await verifyEmail(person, hashToken(token)))
    db.from = from

    const { emailVerifiedAt } = await User.findOrFail(person.id)
    assert.isNotNull(emailVerifiedAt)
    await assertUntold(assert, person)
  })
})

test.group('Whoever invited someone', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  prepared(group)

  test('is told of the answer once, in the app, live and by push', async ({ assert, cleanup }) => {
    for (const [answer, title, name] of [
      ['accepted', 'Gita joined "Family"', 'Gita'],
      ['declined', 'Invitation to "Family" declined', email],
    ] as const) {
      const service = await fakePushService(cleanup)
      const { household, owner } = await createOtherHousehold('Family')
      const member = await createPerson({ household })
      const device = service.device()
      await device.saveFor(owner)
      const person = await guest({ fullName: 'Gita' })
      const row = await inviteTo(household, email)

      await answerInvitation(row.id, answer, person)
      await invitationsSettled()
      const { repeated } = await answerInvitation(row.id, answer, person)
      assert.isTrue(repeated)
      const other = answer === 'accepted' ? 'declined' : 'accepted'
      await assert.rejects(() => answerInvitation(row.id, other, person))
      await invitationsSettled()

      const { items } = await listNotifications(owner)
      assert.lengthOf(items, 1)
      assert.containsSubset(items[0].notification.toJSON(), {
        kind: `invite_${answer}`,
        householdId: household.id,
        invitationId: row.id,
        householdName: 'Family',
        // Who declines gives no name away
        personName: name,
        personEmail: email,
      })
      assert.equal(await unreadCount(owner), 1)
      assert.deepEqual(titlesFor(owner), [title])
      assert.deepEqual(
        device.messages().map((message) => message.title),
        [title]
      )
      const [{ headers }] = device.requests()
      assert.closeTo(Number(headers.ttl), 24 * 3600, 60)
      // Nobody else is, and the invited person has nothing left to read
      await assertUntold(assert, member)
      assert.deepEqual(await kindsFor(person), ['invited'])
      assert.equal(await unreadCount(person), 0)
      await person.merge({ email: `${answer}@example.com` }).save()
    }
  })

  test('sees the household named once, also with several', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Family')
    const { household: second } = await createOtherHousehold('Second')
    await enter(owner, second)
    const row = await inviteTo(household, email)
    await answerInvitation(row.id, 'accepted', await guest({ fullName: 'Gita' }))
    await invitationsSettled()

    assert.deepEqual(titlesFor(owner), ['Gita joined "Family"'])
  })

  test('is told nothing when the answer is taken back', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Family')
    const person = await guest()
    const row = await inviteTo(household, email)
    // Fails after everything else in the transaction
    Notification.after('create', () => {
      throw new Error('No')
    })
    try {
      await assert.rejects(() => answerInvitation(row.id, 'accepted', person), 'No')
    } finally {
      const hooks = Notification.$hooks as unknown as { clear(event: string): void }
      hooks.clear('after:create')
    }

    const { outcome } = await Invitation.findOrFail(row.id)
    assert.isNull(outcome)
    await assertUntold(assert, owner)
    assert.equal(await unreadCount(person), 1)
  })
})

test.group('A push of an invitation', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  prepared(group)

  /** An invited person whose device was off, so that the push is still to be sent */
  async function waiting(cleanup: (undo: () => void) => void) {
    const service = await fakePushService(cleanup)
    const device = service.device()
    const person = await guest()
    await device.saveFor(person)
    device.answer(503)
    const { household } = await createOtherHousehold('Family')
    const row = await inviteTo(household, email)
    await invitationsSettled()
    device.answer(201)

    /** The next attempt */
    const retry = async () => {
      await PushDelivery.query().update({ nextAttemptAt: new Date() })
      await sweepPushes()
      await pushesSettled()
      return device.requests().length - 1
    }
    return { person, household, row, retry }
  }

  test('is tried again while it can be answered', async ({ assert, cleanup }) => {
    const { retry } = await waiting(cleanup)
    assert.lengthOf(await PushDelivery.all(), 1)
    assert.equal(await retry(), 1)
    assert.lengthOf(await PushDelivery.all(), 0)
  })

  test('is dropped once it was {$self}')
    .with(['accepted', 'declined', 'cancelled', 'expired'] as const)
    .run(async ({ assert, cleanup }, end) => {
      const { person, household, row, retry } = await waiting(cleanup)
      if (end === 'expired') await expire(row)
      else if (end === 'cancelled') await cancelInvitation(row.id, ownerOf(household))
      else await answerInvitation(row.id, end, person)

      assert.equal(await retry(), 0)
      assert.lengthOf(await PushDelivery.all(), 0)
    })

  test('ends after a day, and never after the invitation', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const { household } = await createOtherHousehold('Family')
    const row = await inviteTo(household, email)
    const { household: second } = await createOtherHousehold('Second')
    const last = await inviteTo(second, email)
    await change(last, { expiresAt: DateTime.now().plus({ hours: 2 }) })
    const device = service.device()
    await device.saveFor(await guest())
    device.answer(503)

    await sweepInvitations()
    await pushesSettled()

    const rows = await PushDelivery.query().preload('notification').orderBy('id')
    assert.deepEqual(
      rows.map(({ notification }) => notification.invitationId),
      [row.id, last.id]
    )
    const hours = rows.map(({ expiresAt }) => expiresAt.diffNow('hours').hours)
    assert.closeTo(hours[0], 24, 0.1)
    assert.closeTo(hours[1], 2, 0.1)
    const { expiresAt } = await Invitation.findOrFail(last.id)
    assert.isAtMost(rows[1].expiresAt.toMillis(), expiresAt.toMillis())
  })
})

/** These commit, as two transactions at once need two connections */
test.group('Notifications of invitations, two at once', (group) => {
  prepared(group)

  type Cleanup = (undo: () => Promise<void>) => void

  /** Removes the people, with all that is about them, once nothing runs any more */
  const removing = (cleanup: Cleanup, ...people: User[]) =>
    cleanup(async () => {
      await invitationsSettled()
      const ids = people.map(({ id }) => id)
      await db.from('accounts').whereIn('user_id', ids).delete()
      await removePeople(...ids)
      await db.from('notifications').delete()
    })

  test('the server and the worker tell them once', async ({ assert, cleanup }) => {
    const { household, owner } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    const person = await guest()
    removing(cleanup, owner, person)

    await Promise.all([
      notifyInvited(row.id),
      notifyInvited(row.id),
      sweepInvitations(),
      sweepInvitations(),
    ])

    assert.lengthOf(await Notification.query().where('invitationId', row.id), 1)
    assert.lengthOf(await NotificationRecipient.query().where('userId', person.id), 1)
    assert.lengthOf(titlesFor(person), 1)
  })

  test('two invitations take the last place of the day once', async ({ assert, cleanup }) => {
    const person = await guest({ emailVerifiedAt: null })
    const owners: User[] = []
    const rows: Invitation[] = []
    for (let i = 0; i <= INVITED_PER_DAY; i++) {
      const { household, owner } = await createOtherHousehold(`No ${i}`)
      owners.push(owner)
      rows.push(await inviteTo(household, email))
    }
    removing(cleanup, person, ...owners)
    await User.query().where('id', person.id).update({ emailVerifiedAt: new Date() })

    await Promise.all(rows.map(({ id }) => notifyInvited(id)))

    assert.lengthOf(await toldOf(person), INVITED_PER_DAY)
  })

  /** Holds the invitation until this surely waits for it */
  async function whileHeld({ id }: Invitation, ...work: (() => Promise<unknown>)[]) {
    const client = await db.transaction()
    await client.from('invitations').where('id', id).forUpdate().select('id')
    const running: Promise<unknown>[] = []
    for (const start of work) {
      running.push(start())
      await waitForLocks(running.length)
    }
    await client.commit()
    await Promise.all(running)
  }

  test('nobody is told of what is answered or cancelled meanwhile', async ({ assert, cleanup }) => {
    const { household, owner } = await createOtherHousehold()
    const { household: second, owner: other } = await createOtherHousehold('Second')
    const answered = await inviteTo(household, email)
    const cancelled = await inviteTo(second, email)
    const person = await guest()
    removing(cleanup, owner, other, person)

    await whileHeld(
      answered,
      () => answerInvitation(answered.id, 'declined', person),
      () => notifyInvited(answered.id)
    )
    await whileHeld(
      cancelled,
      () => cancelInvitation(cancelled.id, ownerOf(second)),
      () => notifyInvited(cancelled.id)
    )
    await invitationsSettled()

    await assertUntold(assert, person)
    assert.deepEqual(await kindsFor(owner), ['invite_declined'])
  })

  test('telling them holds no invitation while it waits for the person', async ({
    assert,
    cleanup,
  }) => {
    const { household, owner } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    const person = await guest()
    removing(cleanup, owner, person)

    // As an answer does: the person first, then the invitation
    const answering = await db.transaction()
    await answering.from('users').where('id', person.id).forUpdate().select('id')
    const telling = notifyInvited(row.id)
    try {
      await waitForLocks(1)
      const free = await answering
        .from('invitations')
        .where('id', row.id)
        .forUpdate()
        .skipLocked()
        .select('id')
      assert.lengthOf(free, 1)
    } finally {
      await answering.commit()
      await telling
    }

    assert.deepEqual(await toldOf(person), [row.id])
  })

  test('two people who answer each other do not wait for one another', async ({
    assert,
    cleanup,
  }) => {
    for (let round = 0; round < 5; round++) {
      await limiter.clear(['memory'])
      const { household: first, owner: one } = await createOtherHousehold('First')
      const { household: second, owner: two } = await createOtherHousehold('Second')
      removing(cleanup, one, two)
      const toTwo = await inviteTo(first, two.email)
      const toOne = await inviteTo(second, one.email)

      await Promise.all([
        answerInvitation(toTwo.id, 'accepted', two),
        answerInvitation(toOne.id, 'accepted', one),
      ])
      await invitationsSettled()

      assert.deepEqual(await kindsFor(one), ['invite_accepted', 'invited'])
      assert.deepEqual(await kindsFor(two), ['invite_accepted', 'invited'])
    }
  })

  test('an answer that both wait for tells the inviter once', async ({ assert, cleanup }) => {
    const { household, owner } = await createOtherHousehold()
    const row = await inviteTo(household, email)
    const person = await guest()
    removing(cleanup, owner, person)

    await Promise.allSettled(
      (['accepted', 'declined', 'accepted', 'declined'] as const).map((answer) =>
        answerInvitation(row.id, answer, person)
      )
    )
    await invitationsSettled()

    const { outcome } = await Invitation.findOrFail(row.id)
    assert.deepEqual(await kindsFor(owner), [`invite_${outcome}`])
    assert.lengthOf(titlesFor(owner), 1)
  })
})

test.group('The table of notifications', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  prepared(group)

  test('has one "invited" and one answer for an invitation, with its columns', async ({
    assert,
  }) => {
    const { household, owner } = await createOtherHousehold('Family')
    const { id: invitationId } = await inviteTo(household, email)
    const names = { householdName: 'Family', personName: 'Olive', personEmail: owner.email }
    const { id: householdId } = household
    const add = (columns: Parameters<typeof saveAlert>[0]) =>
      db.transaction((client) =>
        saveAlert(columns, { recipients: [owner.id], expiresAt: DateTime.now() }, client)
      )
    const invited = { kind: 'invited' as const, invitationId, ...names }
    const accepted = { ...invited, kind: 'invite_accepted' as const, householdId }

    const shape = /notifications_shape_check/
    await assert.rejects(() => add({ ...invited, householdId }), shape)
    await assert.rejects(() => add({ ...accepted, householdId: null }), shape)
    for (const missing of [...Object.keys(names), 'invitationId']) {
      await assert.rejects(() => add({ ...invited, [missing]: null }), shape)
      await assert.rejects(() => add({ ...accepted, [missing]: null }), shape)
    }
    await assert.rejects(() => add({ ...invited, amount: 1 }), shape)
    await assert.rejects(() => add({ ...invited, outstanding: 1 }), shape)
    await assert.rejects(() => add({ ...accepted, outstanding: 1 }), shape)
    const cost = {
      kind: 'cost_due' as const,
      householdId,
      name: 'Rent',
      amount: 1,
      dueOn: '2026-03-31',
      madeOn: '2026-03-31',
    }
    await add(cost)
    await assert.rejects(() => add({ ...cost, amount: null }), shape)
    await assert.rejects(() => add({ ...cost, personName: 'Olive' }), shape)

    await add(invited)
    await add(accepted)
    const unique = /notifications_invitation_unique/
    await assert.rejects(() => add(invited), unique)
    await assert.rejects(() => add({ ...accepted, kind: 'invite_declined' }), unique)
  })
})
