import User from '#models/user'
import Invitation from '#models/invitation'
import type Household from '#models/household'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { alertChannel, alertTitle, type AlertMessage } from '#services/alerts/alert_text'
import { sweepInvitations } from '#services/households/invitation_alert_service'
import {
  cancelInvitation,
  resendInvitation,
  statusOf,
} from '#services/households/invitation_service'
import { baseUrl, browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createOtherHousehold, createPerson, enter } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, IP, ownerOf } from '#tests/helpers/invitations'
import { listen } from '#tests/helpers/live'
import { forgetMails, invitationLink, resetLink, verificationLink } from '#tests/helpers/mail'

const email = 'guest@example.com'
const password = 'kettle-Moss-4417'

const LIST = '/notifications'
const SETUP = '/households/create'
const GONE = 'What this notification is about no longer exists'

type Item = {
  alert: AlertMessage
  read: boolean
  invitation: { status: string; expiresAt: string } | null
}

type Group = Parameters<Parameters<typeof test.group>[1]>[0]

function takenBack(group: Group) {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    forgetMails()
    return limiter.clear(['memory'])
  })
  group.each.setup(() => () => invitationsSettled())
}

async function signedIn(person: User, secret = 'password') {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: secret })

  return visit
}

const guest = (fields: Parameters<typeof createPerson>[0] = {}) =>
  createPerson({ email, fullName: 'Gita', household: null, ...fields })

/** "Family", whose owner has a name, and someone invited to it */
async function family() {
  const { household, owner } = await createOtherHousehold('Family')
  await owner.merge({ fullName: 'Olive' }).save()

  return { household, owner }
}

async function listed(visit: Browser) {
  const { props, flash, component } = await inertiaPage(visit, LIST)
  const items = props.notifications as Item[]

  return {
    component,
    flash,
    items,
    householdId: props.householdId,
    unread: props.unreadNotifications,
    titles: items.map(({ alert }) => alertTitle(alert)),
    /** Of invitations, whether they can still be answered */
    states: items.map(({ invitation }) => invitation?.status ?? null),
  }
}

const answer = (visit: Browser, { id }: Invitation, how: 'accept' | 'decline', from = LIST) =>
  visit(`/invitations/${id}/${how}`, {}, 'POST', from)

const open = (visit: Browser, { alert }: Item) =>
  visit(`${LIST}/${alert.id}/open`, {}, 'POST', LIST)

const locationOf = (response: Response) =>
  response.headers.get('location')?.replace(baseUrl(), '') ?? null

const openIdOf = async ({ id }: User) => {
  const { currentHouseholdId } = await User.findOrFail(id)
  return currentHouseholdId
}

const expire = ({ id }: Invitation) =>
  Invitation.query()
    .where('id', id)
    .update({ expiresAt: DateTime.now().minus({ second: 1 }) })

test.group('An invitation in the list of notifications', (group) => {
  takenBack(group)

  test('arrives live, once, and so does its answer, each to one person', async ({ assert }) => {
    const { household, owner } = await family()
    const member = await createPerson({ household })
    // Without a household
    const person = await guest()
    const visits = [await signedIn(owner), await signedIn(person), await signedIn(member)]
    const screens = []
    for (const [index, { id }] of [owner, person, member].entries()) {
      screens.push(await listen(visits[index], `screen${index}`, alertChannel(id)))
    }

    // The whole way through this process, which is the web server
    await inertiaPage(visits[0], '/household')
    await visits[0]('/invitations', { email }, 'POST', '/household')
    await invitationsSettled()
    const row = await Invitation.firstOrFail()
    await answer(visits[1], row, 'accept')
    await invitationsSettled()

    for (const screen of screens) await screen.close()
    const titles = screens.map(({ messages }) =>
      messages.map(({ payload }) => (payload.alerts as AlertMessage[]).map(alertTitle))
    )
    assert.deepEqual(titles, [[['Gita joined "Family"']], [['Invitation to "Family"']], []])
  })

  test('has what is needed to answer it, for someone without a household', async ({ assert }) => {
    const { household, owner } = await family()
    const person = await guest()
    const row = await inviteTo(household, email)
    const visit = await signedIn(person)

    const { items, unread, householdId, component } = await listed(visit)

    assert.equal(component, 'notifications/index')
    assert.isNull(householdId)
    assert.equal(unread, 1)
    assert.lengthOf(items, 1)
    assert.deepEqual(items[0].alert, {
      kind: 'invited',
      id: items[0].alert.id,
      householdName: null,
      invitationId: row.id,
      household: 'Family',
      person: 'Olive',
      personEmail: owner.email,
    })
    assert.deepEqual(items[0].invitation, { status: 'open', expiresAt: row.expiresAt.toISO()! })
    // No id of the household, or anything else of it
    const { props } = await inertiaPage(visit, LIST)
    assert.notInclude(JSON.stringify(props), `"householdId":${household.id}`)
    assert.notInclude(JSON.stringify(props), row.hash)
  })

  for (const [how, status, flash] of [
    ['accept', 'accepted', 'You joined "Family"'],
    ['decline', 'declined', 'You declined to join "Family"'],
  ] as const) {
    test(`can be answered there: ${how}`, async ({ assert }) => {
      const { household, owner } = await family()
      const person = await guest()
      const row = await inviteTo(household, email)
      const visit = await signedIn(person)
      const otherTab = await signedIn(person)
      await listed(otherTab)

      const response = await answer(visit, row, how)
      await invitationsSettled()

      assert.equal(locationOf(response), '/dashboard')
      assert.equal(await openIdOf(person), how === 'accept' ? household.id : null)
      const after = await listed(visit)
      assert.equal(after.flash?.success, flash)
      assert.deepEqual(after.states, [status])
      assert.equal(after.unread, 0)

      // Another tab, whose list is old: the same answer, then the other one
      await answer(otherTab, row, how)
      const again = await listed(otherTab)
      assert.match(again.flash!.success, /^You already /)
      const refused = await answer(otherTab, row, how === 'accept' ? 'decline' : 'accept')
      assert.equal(locationOf(refused), LIST)
      const back = await listed(otherTab)
      assert.equal(back.flash?.error, `This invitation was ${status} already`)
      assert.deepEqual(back.states, [status])

      // The owner has one, with nothing to answer, and it leads to the household
      const { items, unread, states } = await listed(await signedIn(owner))
      assert.equal(unread, 1)
      assert.deepEqual(states, [null])
      assert.equal(items[0].alert.kind, how === 'accept' ? 'invite_accepted' : 'invite_declined')
    })
  }

  test('is answered in the list once it was on the page of the mail', async ({ assert }) => {
    const { household } = await family()
    const person = await guest()
    const row = await inviteTo(household, email)
    const visit = await signedIn(person)
    await visit(await invitationLink(email))
    const { props } = await inertiaPage(visit, '/invitation')
    assert.equal(props.state, 'ready')

    await answer(visit, row, 'decline', '/invitation')

    const { states, unread } = await listed(visit)
    assert.deepEqual(states, ['declined'])
    assert.equal(unread, 0)
  })

  test('says when it was cancelled or is too old, and when it was renewed', async ({ assert }) => {
    const { household } = await family()
    const person = await guest()
    const row = await inviteTo(household, email)
    const visit = await signedIn(person)

    await expire(row)
    const old = await listed(visit)
    assert.deepEqual(old.states, ['expired'])
    await answer(visit, row, 'accept')
    const refused = await listed(visit)
    assert.equal(refused.flash?.error, 'This invitation is too old. Ask for a new one')

    await resendInvitation(row.id, ownerOf(household), IP, Promise.resolve())
    await invitationsSettled()
    const renewed = await listed(visit)
    assert.deepEqual(renewed.states, ['open'])

    await cancelInvitation(row.id, ownerOf(household))
    const response = await answer(visit, row, 'accept')
    assert.equal(locationOf(response), LIST)
    const cancelled = await listed(visit)
    assert.equal(cancelled.flash?.error, 'This invitation was cancelled')
    assert.deepEqual(cancelled.states, ['cancelled'])
    assert.isNull(await openIdOf(person))
  })
})

test.group('Opening a notification of an invitation', (group) => {
  takenBack(group)

  test('stays on the list for whoever is invited, in any state', async ({ assert }) => {
    const { household } = await family()
    const { household: home } = await createOtherHousehold('Home')
    for (const [address, theirs] of [
      [email, null],
      ['other@example.com', home],
    ] as [string, Household | null][]) {
      const person = await guest({ email: address, household: theirs })
      const row = await inviteTo(household, address)
      const visit = await signedIn(person)
      const { items } = await listed(visit)

      for (const change of [null, () => cancelInvitation(row.id, ownerOf(household))]) {
        await change?.()
        assert.equal(locationOf(await open(visit, items[0])), LIST)
        const { flash } = await listed(visit)
        assert.isUndefined(flash?.error)
        // Never the household that they are not in
        assert.equal(await openIdOf(person), theirs?.id ?? null)
      }
    }
  })

  test('leads whoever invited to that household, opened first', async ({ assert }) => {
    for (const how of ['accept', 'decline'] as const) {
      const { household, owner } = await family()
      const { household: second } = await createOtherHousehold('Second')
      await enter(owner, second)
      const row = await inviteTo(household, email)
      const person = await guest()
      await answer(await signedIn(person), row, how)
      await invitationsSettled()
      const visit = await signedIn(owner)
      const { items, titles } = await listed(visit)
      // It names the household once, although they are in several
      const title = how === 'accept' ? 'Gita joined "Family"' : 'Invitation to "Family" declined'
      assert.deepEqual(titles, [title])

      assert.equal(locationOf(await open(visit, items[0])), '/household')

      assert.equal(await openIdOf(owner), household.id)
      const { props, flash } = await inertiaPage(visit, '/household')
      assert.equal(props.householdId, household.id)
      assert.equal(flash?.success, 'Opened "Family"')
      await person.merge({ email: `${how}@example.com` }).save()
    }
  })

  test('is for its recipient only', async ({ assert }) => {
    const { household, owner } = await family()
    const member = await createPerson({ household })
    const person = await guest()
    const row = await inviteTo(household, email)
    const { items: invited } = await listed(await signedIn(person))
    await answer(await signedIn(person), row, 'decline')
    await invitationsSettled()
    const { items: answered } = await listed(await signedIn(owner))

    const mine = [
      [member, [invited[0], answered[0]]],
      [owner, [invited[0]]],
      [person, [answered[0]]],
    ] as const
    for (const [other, items] of mine) {
      const visit = await signedIn(other)
      const before = await listed(visit)
      for (const item of items) {
        await open(visit, item)
        const { flash } = await listed(visit)
        assert.equal(flash?.error, GONE)
        await visit(`${LIST}/${item.alert.id}/read`, {}, 'POST', LIST)
        assert.notInclude(
          before.items.map(({ alert }) => alert.id),
          item.alert.id
        )
      }
      const after = await listed(visit)
      assert.equal(after.unread, before.unread)
    }
    const { rows } = await db.rawQuery('select count(*) as total from notification_recipients')
    assert.equal(rows[0].total, 2)
  })
})

test.group('An address that is confirmed over HTTP', (group) => {
  takenBack(group)

  /** Two households invite an address that has no confirmed account */
  async function invitedTwice() {
    const { household: first } = await createOtherHousehold('One')
    const { household: second } = await createOtherHousehold('Two')
    const rows = [await inviteTo(first, email)]
    const link = await invitationLink(email)
    rows.push(await inviteTo(second, email))

    return { rows, link }
  }

  /** What they were told, as [title, state], and how many are unread */
  async function assertTold(assert: Assert, visit: Browser, expected: [string, string][]) {
    // The very next page has them
    const { titles, states, unread } = await listed(visit)
    assert.deepEqual(
      titles.map((title, index) => [title, states[index]]),
      expected.toReversed()
    )
    assert.equal(unread, expected.length)
    // And nothing is left for the worker
    await sweepInvitations()
    const { titles: later } = await listed(visit)
    assert.lengthOf(later, expected.length)
  }

  const both: [string, string][] = [
    ['Invitation to "One"', 'open'],
    ['Invitation to "Two"', 'open'],
  ]
  const form = { fullName: 'Gita', email, password, passwordConfirmation: password }

  test('by its own link', async ({ assert }) => {
    await invitedTwice()
    const visit = browser()
    await visit('/register')
    await visit('/register', form)
    assert.equal(locationOf(await visit(LIST)), '/verify-email')

    await visit(await verificationLink(email))
    await visit('/verify-email/confirm', {}, 'POST')

    await assertTold(assert, visit, both)
  })

  test('by a new password', async ({ assert }) => {
    await invitedTwice()
    const person = await guest({ emailVerifiedAt: null })
    const visit = browser()
    await visit('/forgot-password')
    await visit('/forgot-password', { email })
    await visit(await resetLink(email))
    await visit('/reset-password', { password, passwordConfirmation: password })

    await assertTold(assert, await signedIn(person, password), both)
  })

  test('by registering through an invitation', async ({ assert }) => {
    const { link } = await invitedTwice()
    const visit = browser()
    await visit(link)
    await visit('/invitation')
    await visit('/register')
    assert.equal(locationOf(await visit('/register', form)), '/invitation')

    await assertTold(assert, visit, both)
  })

  test('by answering with the link, of all but that one', async ({ assert }) => {
    const { rows, link } = await invitedTwice()
    const visit = await signedIn(await guest({ emailVerifiedAt: null }))
    await visit(link)
    const response = await answer(visit, rows[0], 'decline', '/invitation')
    assert.equal(locationOf(response), '/dashboard')
    await invitationsSettled()

    await assertTold(assert, visit, both.slice(1))
    assert.equal(statusOf(await Invitation.findOrFail(rows[0].id)), 'declined')
    // Also shown on the page to create a household
    const { props } = await inertiaPage(visit, SETUP)
    assert.lengthOf(props.invitations as [], 1)
  })
})
