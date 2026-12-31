import User from '#models/user'
import Account from '#models/account'
import EmailToken from '#models/email_token'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Invitation from '#models/invitation'
import Notification from '#models/notification'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import emitter from '@adonisjs/core/services/emitter'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  cancelInvitation,
  INVITES_PER_INVITER_AND_EMAIL,
  statusOf,
} from '#services/households/invitation_service'
import {
  baseUrl,
  browser,
  inertiaPage,
  type Browser,
  comparableHeaders,
} from '#tests/helpers/browser'
import { createOtherHousehold, createPerson } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, ownerOf } from '#tests/helpers/invitations'
import {
  forgetMails,
  invitationLink,
  invitationLinks,
  invitationMails,
  resetLink,
  verificationMails,
} from '#tests/helpers/mail'

const email = 'guest@example.com'
const password = 'kettle-Moss-4417'
const form = { fullName: 'New Guest', email, password, passwordConfirmation: password }

const PAGE = '/household'
const INVITATION = '/invitation'
const SETUP = '/households/create'
const NOTICE = '/verify-email'
const MISSING = 'This invitation does not exist'
const SESSION = 'adonis-session'

type Group = Parameters<Parameters<typeof test.group>[1]>[0]

function takenBack(group: Group) {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    forgetMails()
    return limiter.clear(['memory'])
  })
  group.each.setup(() => () => invitationsSettled())
}

function assertRedirect(assert: Assert, response: Response, to: string) {
  assert.include([302, 303], response.status)
  assert.equal(response.headers.get('location')?.replace(baseUrl(), ''), to)
}

type SignIn = { secret?: string; visit?: Browser; remember?: string }

async function signIn(
  address: string,
  { secret = 'password', visit = browser(), ...rest }: SignIn = {}
) {
  await visit('/login')
  const response = await visit('/login', { email: address, password: secret, ...rest })

  return { visit, response }
}

async function signedIn(person: User) {
  const { visit } = await signIn(person.email)
  return visit
}

const guest = (fields: Parameters<typeof createPerson>[0] = {}) =>
  createPerson({ email, household: null, ...fields })

/** "Family", with its owner signed in, and an invitation to an address */
async function family(address = email) {
  const { household, owner } = await createOtherHousehold('Family')
  await owner.merge({ fullName: 'Olive Owner' }).save()
  const invitation = await inviteTo(household, address)

  return { household, owner, invitation, link: await invitationLink(address) }
}

/** Opens a link, and gives the page it leads to */
async function open(visit: Browser, link: string) {
  await visit(link)
  return inertiaPage(visit, INVITATION)
}

const answerTo = (
  visit: Browser,
  { id }: Invitation,
  answer: 'accept' | 'decline',
  from?: string
) => visit(`/invitations/${id}/${answer}`, {}, 'POST', from ?? INVITATION)

const statusNow = async ({ id }: Invitation) => statusOf(await Invitation.findOrFail(id))
const userAt = (address = email) => User.findByOrFail('email', address)
const isVerified = async (address = email) => {
  const { emailVerifiedAt } = await userAt(address)
  return emailVerifiedAt !== null
}
const membersIn = async ({ id }: Household) => {
  const rows = await HouseholdMember.query().where('householdId', id).orderBy('id')
  return rows.map(({ userId }) => userId)
}
const expire = ({ id }: Invitation) =>
  Invitation.query()
    .where('id', id)
    .update({ expiresAt: DateTime.now().minus({ second: 1 }) })

test.group('The page of a household', (group) => {
  takenBack(group)

  test('lets its owner invite, send again and cancel', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Family')
    const visit = await signedIn(owner)
    await inertiaPage(visit, PAGE)

    const response = await visit('/invitations', { email: ' Guest@Example.COM ' }, 'POST', PAGE)
    assertRedirect(assert, response, PAGE)
    const { props, flash, component } = await inertiaPage(visit, PAGE)
    assert.equal(component, 'households/show')
    assert.equal(flash?.success, `Invited ${email}`)
    assert.equal(props.ownerId, owner.id)
    const row = await Invitation.findByOrFail('householdId', household.id)
    assert.deepEqual(props.invitations, [
      { id: row.id, email, status: 'open', expiresAt: row.expiresAt.toISO() },
    ])

    await visit('/invitations', { email }, 'POST', PAGE)
    const refused = await inertiaPage(visit, PAGE)
    assert.match(refused.props.errors.email, /already invited/)

    const [first] = await invitationLinks(email)
    assertRedirect(assert, await visit(`/invitations/${row.id}/resend`, {}, 'POST', PAGE), PAGE)
    const [, second] = await invitationLinks(email)
    const guestVisit = browser()
    const old = await open(guestVisit, first)
    assert.equal(old.props.state, 'unknown')
    const fresh = await open(guestVisit, second)
    assert.equal(fresh.props.state, 'guest')

    assertRedirect(assert, await visit(`/invitations/${row.id}/cancel`, {}, 'POST', PAGE), PAGE)
    const after = await inertiaPage(visit, PAGE)
    assert.equal(after.flash?.success, `Cancelled the invitation of ${email}`)
    assert.equal(await statusNow(row), 'cancelled')
  })

  test('says who is in the household already', async ({ assert }) => {
    const { household, owner } = await createOtherHousehold('Family')
    const member = await createPerson({ household })
    const visit = await signedIn(owner)

    for (const taken of [owner.email, member.email.toUpperCase()]) {
      await visit('/invitations', { email: taken }, 'POST', PAGE)
      const { props } = await inertiaPage(visit, PAGE)
      assert.deepEqual(props.errors, { email: 'This person is already in this household' })
    }
    await visit('/invitations', { email: 'a@b' }, 'POST', PAGE)
    const { props } = await inertiaPage(visit, PAGE)
    assert.property(props.errors, 'email')
    assert.lengthOf(await Invitation.all(), 0)
  })

  test('shows other members who is there, but not who is invited', async ({ assert }) => {
    const { household, owner, invitation } = await family()
    const member = await createPerson({ household })
    const visit = await signedIn(member)

    const page = await inertiaPage(visit, PAGE)
    const members = page.props.members as { id: number }[]
    assert.deepEqual(
      members.map(({ id }) => id),
      [owner.id, member.id]
    )
    assert.isNull(page.props.invitations)
    assert.notInclude(JSON.stringify(page), email)

    await visit('/invitations', { email: 'other@example.com' }, 'POST', PAGE)
    const refused = await inertiaPage(visit, PAGE)
    assert.match(refused.props.errors.form, /Only the owner of this household/)
    for (const action of ['resend', 'cancel']) {
      await visit(`/invitations/${invitation.id}/${action}`, {}, 'POST', PAGE)
      const { flash } = await inertiaPage(visit, PAGE)
      assert.match(flash!.error, /Only the owner of this household/)
    }
    assert.lengthOf(await Invitation.all(), 1)
    assert.equal(await statusNow(invitation), 'open')
  })

  test('knows no invitation of another household', async ({ assert }) => {
    const { invitation } = await family()
    const { owner } = await createOtherHousehold('Another')
    const visit = await signedIn(owner)

    for (const id of [invitation.id, 2_147_483_647, '99999999999999999999']) {
      for (const action of ['resend', 'cancel']) {
        await visit(`/invitations/${id}/${action}`, {}, 'POST', PAGE)
        const { flash } = await inertiaPage(visit, PAGE)
        assert.equal(flash?.error, MISSING)
      }
    }
    assert.lengthOf(await invitationMails(email), 1)
    assert.equal(await statusNow(invitation), 'open')
  })

  test('says when too many were sent', async ({ assert }) => {
    const { owner, household, invitation } = await family()
    const visit = await signedIn(owner)
    for (let sent = 1; sent < INVITES_PER_INVITER_AND_EMAIL; sent++) {
      await visit(`/invitations/${invitation.id}/resend`, {}, 'POST', PAGE)
    }

    await visit(`/invitations/${invitation.id}/resend`, {}, 'POST', PAGE)
    const { flash } = await inertiaPage(visit, PAGE)
    assert.equal(flash?.error, 'Too many invitations were sent, try again in 24 hours')
    await cancelInvitation(invitation.id, ownerOf(household))
    await visit('/invitations', { email }, 'POST', PAGE)
    const { props } = await inertiaPage(visit, PAGE)
    assert.match(props.errors.form, /Too many invitations/)
  })
})

test.group('Whether an invited address has an account', (group) => {
  takenBack(group)

  test('changes nothing that the inviter gets, or that is done meanwhile', async ({
    assert,
    cleanup,
  }) => {
    await createOtherHousehold('First')
    const { owner: elsewhere } = await createOtherHousehold('Another')
    await elsewhere.merge({ email: 'member@example.com' }).save()
    await createPerson({ email: 'waits1@example.com', household: null, emailVerifiedAt: null })
    await createPerson({ email: 'alone1@example.com', household: null })

    const client = db.connection().getWriteClient()
    let queries: string[] = []
    /** Whether the inviter still waits. What comes later may differ. */
    let waiting = false
    const keep = ({ sql }: { sql: string }) => {
      if (waiting) queries.push(sql.replace(/trx\d+/, 'trx'))
    }
    client.on('query', keep)
    cleanup(() => void client.removeListener('query', keep))
    cleanup(emitter.on('http:request_completed', () => void (waiting = false)))
    const told: string[] = []
    /** What a request asks the database until its answer is out */
    const during = async (request: () => Promise<Response>) => {
      queries = []
      waiting = true
      const response = await request()
      await invitationsSettled()
      assert.isFalse(waiting)
      const headers = comparableHeaders(response)
      for (const name of ['date', 'x-request-id', 'set-cookie']) delete headers[name]
      return { status: response.status, headers, queries }
    }

    const answers = []
    for (const address of [
      'nobody@example.com',
      'member@example.com',
      'waits1@example.com',
      'alone1@example.com',
    ]) {
      const { household, owner } = await createOtherHousehold('Family')
      const visit = await signedIn(owner)
      await inertiaPage(visit, PAGE)
      const invited = await during(() => visit('/invitations', { email: address }, 'POST', PAGE))
      const { props, flash } = await inertiaPage(visit, PAGE)
      const [invitation] = props.invitations as Record<string, unknown>[]
      const row = await Invitation.findByOrFail('householdId', household.id)
      assert.lengthOf(await invitationMails(address), 1)
      const [mail] = await invitationMails(address)
      if (await Notification.findBy('invitationId', row.id)) told.push(address)
      const again = await during(() => visit(`/invitations/${row.id}/resend`, {}, 'POST', PAGE))
      const { flash: secondFlash } = await inertiaPage(visit, PAGE)
      const cancelled = await during(() => visit(`/invitations/${row.id}/cancel`, {}, 'POST', PAGE))

      answers.push(
        JSON.parse(
          JSON.stringify({
            invited,
            again,
            cancelled,
            secondFlash,
            errors: props.errors,
            flash,
            invitation: { ...invitation, id: 0, expiresAt: '' },
            stored: { ...row.toJSON(), ...times, id: 0, householdId: 0, invitedBy: 0, hash: '' },
            mail: String(mail.text)
              .replace(/token=\S+/, '')
              .replace(owner.email, ''),
          }).replaceAll(address, '#address')
        )
      )
    }

    assert.equal(answers[0].flash.success, 'Invited #address')
    for (const { queries: asked } of [answers[0].invited, answers[0].again]) {
      assert.isAbove(asked.length, 5)
      assert.notMatch(asked.join('\n'), /notifications"/)
    }
    // Only these have a confirmed account, which got its notification later
    assert.deepEqual(told, ['member@example.com', 'alone1@example.com'])
    for (const other of answers.slice(1)) assert.deepEqual(other, answers[0])
  })

  const times = { expiresAt: '', createdAt: '', updatedAt: '' }
})

test.group('The link of an invitation', (group) => {
  takenBack(group)

  test('leaves no trace of the token', async ({ assert }) => {
    const { link, invitation } = await family()
    const token = link.split('token=')[1]
    const visit = browser()

    const response = await visit(link)
    assertRedirect(assert, response, INVITATION)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const page = await visit(INVITATION)
    assert.equal(page.headers.get('cache-control'), 'no-store')
    const html = await page.text()
    assert.include(html, 'Family')
    assert.notInclude(html, token)
    assert.notInclude(html, invitation.hash)
  })

  test('changes nothing when it is opened, by a scanner or the person', async ({ assert }) => {
    const { link, invitation } = await family()
    const waiting = await guest({ emailVerifiedAt: null })

    const scanner = browser()
    for (const method of ['GET', 'HEAD', 'GET']) await scanner(link, undefined, method)
    await scanner(INVITATION)
    const visit = await signedIn(waiting)
    const { props } = await open(visit, link)

    assert.equal(props.state, 'ready')
    assert.isFalse(await isVerified())
    assert.equal(await statusNow(invitation), 'open')
    // And it opens nothing else
    assertRedirect(assert, await visit('/dashboard'), NOTICE)
  })

  test('shows the household and who invites, signed out', async ({ assert }) => {
    const { link, owner, invitation } = await family()
    const visit = browser()
    const { props } = await open(visit, link)

    const { expiresAt } = await Invitation.findOrFail(invitation.id)
    assert.equal(props.state, 'guest')
    assert.deepEqual(props.invitation, {
      id: invitation.id,
      email,
      household: 'Family',
      inviter: 'Olive Owner',
      inviterEmail: owner.email,
      expiresAt: expiresAt.toISO(),
    })
    assertRedirect(assert, await answerTo(visit, invitation, 'accept'), '/login')
    assert.equal(await statusNow(invitation), 'open')
  })

  test('does not work when it is made up', async ({ assert }) => {
    const { link } = await family()
    for (const bad of [
      '/invitation/link',
      '/invitation/link?token=made-up',
      link.replace('token=', 'token[]='),
      `${link}A`,
    ]) {
      const { props } = await open(browser(), bad)
      assert.equal(props.state, 'unknown')
      assert.isNull(props.invitation)
    }
    const { props } = await inertiaPage(browser(), INVITATION)
    assert.equal(props.state, 'unknown')
  })

  test('says what became of the invitation, and to whom', async ({ assert }) => {
    const { link, household, invitation } = await family()
    const person = await guest()
    const visits = {
      guest: browser(),
      invited: await signedIn(person),
      other: await signedIn(await createPerson({ household: null })),
    }
    const states = async () => {
      const seen: Record<string, unknown> = {}
      for (const [who, visit] of Object.entries(visits)) {
        const page = await open(visit, link)
        seen[who] = page.props.state
        // Only someone who can answer sees more than that
        if (page.props.state === 'guest' || page.props.state === 'ready') continue
        assert.notInclude(JSON.stringify(page.props), 'Family')
        if (who === 'other' && page.props.state !== 'someone_else') {
          assert.notInclude(JSON.stringify(page.props), email)
        }
      }
      return seen
    }

    assert.deepEqual(await states(), { guest: 'guest', invited: 'ready', other: 'someone_else' })
    await expire(invitation)
    assert.deepEqual(await states(), { guest: 'expired', invited: 'expired', other: 'expired' })
    const change = (fields: object) =>
      Invitation.query()
        .where('id', invitation.id)
        .update({
          expiresAt: DateTime.now().plus({ days: 1 }),
          closedAt: DateTime.now(),
          ...fields,
        })
    await change({ outcome: 'cancelled' })
    assert.deepEqual(await states(), {
      guest: 'cancelled',
      invited: 'cancelled',
      other: 'cancelled',
    })
    for (const outcome of ['accepted', 'declined']) {
      await change({ outcome })
      assert.deepEqual(await states(), { guest: 'answered', invited: outcome, other: 'answered' })
    }
    assert.notInclude(await membersIn(household), person.id)
  })
})

test.group('Registering through an invitation', (group) => {
  takenBack(group)

  /** A browser that has opened the link and goes on to register */
  async function onTheWay(link: string) {
    const visit = browser()
    await open(visit, link)
    const register = await inertiaPage(visit, '/register')

    return { visit, register }
  }

  test('with the invited address confirms it, and leads back', async ({ assert }) => {
    const { link, household, invitation, owner } = await family()
    const { visit, register } = await onTheWay(link)
    assert.equal(register.props.invitedEmail, email)

    const before = visit.cookies.get(SESSION)
    assertRedirect(assert, await visit('/register', form), INVITATION)
    assert.notEqual(visit.cookies.get(SESSION), before)
    assert.isTrue(await isVerified())
    assert.lengthOf(await verificationMails(email), 0)
    const page = await inertiaPage(visit, INVITATION)
    assert.equal(page.props.state, 'ready')
    assert.equal(await statusNow(invitation), 'open')

    assertRedirect(assert, await answerTo(visit, invitation, 'accept'), '/dashboard')
    const dashboard = await inertiaPage(visit, '/dashboard')
    assert.equal(dashboard.flash?.success, 'You joined "Family"')
    assert.equal(dashboard.props.householdId, household.id)
    const person = await userAt()
    assert.deepEqual(await membersIn(household), [owner.id, person.id])
    assert.lengthOf(await Account.query().where('userId', person.id), 1)
  })

  test('with another address confirms nothing, and gives no answer', async ({ assert }) => {
    const { link, invitation } = await family()
    const { visit } = await onTheWay(link)
    const other = 'other@example.com'

    assertRedirect(assert, await visit('/register', { ...form, email: other }), NOTICE)
    assert.isFalse(await isVerified(other))
    assert.lengthOf(await verificationMails(other), 1)

    const { props } = await inertiaPage(visit, INVITATION)
    assert.equal(props.state, 'someone_else')
    assert.isNull(props.invitation)
    await answerTo(visit, invitation, 'accept')
    const { flash } = await inertiaPage(visit, INVITATION)
    assert.equal(flash?.error, MISSING)
    assert.isFalse(await isVerified(other))
    assert.equal(await statusNow(invitation), 'open')
  })

  test('confirms nothing once the invitation is over', async ({ assert }) => {
    const { link, invitation, household } = await family()
    const { visit } = await onTheWay(link)
    await cancelInvitation(invitation.id, ownerOf(household))
    const register = await inertiaPage(visit, '/register')
    assert.isNull(register.props.invitedEmail)

    assertRedirect(assert, await visit('/register', form), NOTICE)
    assert.isFalse(await isVerified())
  })

  test('without the link confirms nothing, although invited', async ({ assert }) => {
    await family()
    const visit = browser()
    const register = await inertiaPage(visit, '/register')
    assert.isNull(register.props.invitedEmail)
    assertRedirect(assert, await visit('/register', form), NOTICE)
    assert.isFalse(await isVerified())
  })
})

test.group('Signing in through an invitation', (group) => {
  takenBack(group)

  test('leads back to it, also after a wrong password, for a person with a household', async ({
    assert,
  }) => {
    const { link, household, invitation } = await family()
    const { household: home } = await createOtherHousehold('Home')
    const person = await guest({ household: home })
    const tab = await signedIn(person)
    await inertiaPage(tab, '/accounts')

    const visit = browser()
    await open(visit, link)
    const login = await inertiaPage(visit, '/login')
    assert.equal(login.props.invitedEmail, email)
    await signIn(email, { visit, secret: 'wrong' })
    const { response } = await signIn(email, { visit, remember: 'true' })
    assertRedirect(assert, response, INVITATION)

    // The session ends, and "Remember me" starts another when the link is opened
    visit.cookies.delete(SESSION)
    const page = await open(visit, link)
    assert.equal(page.props.state, 'ready')
    assertRedirect(assert, await answerTo(visit, invitation, 'accept'), '/dashboard')

    await person.refresh()
    assert.equal(person.currentHouseholdId, household.id)
    // The browser forgets the pages of the household that was open before
    const dashboard = (await inertiaPage(visit, '/dashboard')) as { clearHistory?: boolean }
    assert.isTrue(dashboard.clearHistory)

    // A page of the other household cannot save here
    await tab('/accounts', { type: 'bank', name: 'City', openingBalance: '0' })
    const stale = await inertiaPage(tab, '/accounts')
    assert.match(stale.props.errors.household, /Another household was opened/)
    assert.isNull(await Account.findBy('name', 'City'))
  })

  test('declines, and can say so again but not change it', async ({ assert }) => {
    const { link, household, invitation } = await family()
    const visit = await signedIn(await guest())
    await open(visit, link)

    assertRedirect(assert, await answerTo(visit, invitation, 'decline'), '/dashboard')
    const setup = await inertiaPage(visit, SETUP)
    assert.equal(setup.flash?.success, 'You declined to join "Family"')
    assert.lengthOf(setup.props.invitations as [], 0)

    await answerTo(visit, invitation, 'decline')
    const again = await inertiaPage(visit, SETUP)
    assert.equal(again.flash?.success, 'You already declined to join "Family"')
    assertRedirect(assert, await answerTo(visit, invitation, 'accept'), INVITATION)
    const refused = await inertiaPage(visit, INVITATION)
    assert.equal(refused.flash?.error, 'This invitation was declined already')
    assert.equal(refused.props.state, 'declined')
    assert.lengthOf(await membersIn(household), 1)
  })

  test('as someone else says whom it is for, and lets them come back', async ({ assert }) => {
    const { link, household, invitation } = await family()
    await guest()
    const visit = await signedIn(await createPerson({ household: null }))

    const page = await open(visit, link)
    assert.equal(page.props.state, 'someone_else')
    assert.equal(page.props.invitedEmail, email)
    assert.isNull(page.props.invitation)
    assert.notInclude(JSON.stringify(page.props), 'Family')
    for (const answer of ['accept', 'decline'] as const) {
      await answerTo(visit, invitation, answer)
      const { flash } = await inertiaPage(visit, INVITATION)
      assert.equal(flash?.error, MISSING)
    }
    assert.lengthOf(await membersIn(household), 1)

    assertRedirect(assert, await visit('/logout', {}), '/login')
    const { response } = await signIn(email, { visit })
    assertRedirect(assert, response, INVITATION)
    const mine = await inertiaPage(visit, INVITATION)
    assert.equal(mine.props.state, 'ready')
  })

  test('answers the invitation on the page, not that of a later link', async ({ assert }) => {
    const { link, invitation, household } = await family()
    const { household: second } = await createOtherHousehold('Second')
    const visit = await signedIn(await guest({ emailVerifiedAt: null }))
    await open(visit, link)
    await inviteTo(second, email)
    await visit(await invitationLink(email))

    // Not yet confirmed, so the link that is open now has to be of the same one
    await answerTo(visit, invitation, 'accept')
    assert.lengthOf(await membersIn(household), 1)
    assert.lengthOf(await membersIn(second), 1)
    await open(visit, link)
    await answerTo(visit, invitation, 'accept')
    assert.lengthOf(await membersIn(household), 2)
    assert.lengthOf(await membersIn(second), 1)
  })
})

test.group('An account that has not confirmed the invited address', (group) => {
  takenBack(group)

  test('answers with the link, which confirms it', async ({ assert }) => {
    for (const answer of ['accept', 'decline'] as const) {
      const address = `${answer}@example.com`
      const { link, invitation, household } = await family(address)
      const person = await guest({ email: address, emailVerifiedAt: null })
      const visit = await signedIn(person)
      await open(visit, link)
      assert.isFalse(await isVerified(address))

      assertRedirect(assert, await answerTo(visit, invitation, answer), '/dashboard')
      assert.isTrue(await isVerified(address))
      const members = await membersIn(household)
      assert.equal(members.includes(person.id), answer === 'accept')
    }
  })

  test('sees and answers nothing without it, so a stranger gains nothing by waiting', async ({
    assert,
  }) => {
    // A stranger takes the address of someone who is invited later
    const stranger = browser()
    await stranger('/register')
    await stranger('/register', {
      ...form,
      password: 'strange-Rs-1',
      passwordConfirmation: 'strange-Rs-1',
    })
    const { link, invitation, household } = await family()

    const page = await inertiaPage(stranger, INVITATION)
    assert.equal(page.props.state, 'unknown')
    for (const path of [PAGE, SETUP, '/dashboard']) {
      assertRedirect(assert, await stranger(path), NOTICE)
    }
    for (const id of [invitation.id, 2_147_483_647]) {
      for (const answer of ['accept', 'decline']) {
        await stranger(`/invitations/${id}/${answer}`, {}, 'POST', NOTICE)
        const notice = await inertiaPage(stranger, NOTICE)
        assert.equal(notice.flash?.error, MISSING)
        assert.notInclude(JSON.stringify(notice), 'Family')
      }
    }

    // The owner of the address opens the link. That makes the account no more trusted
    const owner = browser()
    const opened = await open(owner, link)
    assert.equal(opened.props.state, 'guest')
    await answerTo(owner, invitation, 'accept')
    await owner('/register', form)
    const taken = await inertiaPage(owner, '/register')
    assert.property(taken.props.errors, 'email')
    assert.isFalse(await isVerified())
    assert.equal(await statusNow(invitation), 'open')

    // They take the account over by its password, which shuts the stranger out
    await owner('/forgot-password', { email })
    await owner(await resetLink(email))
    await owner('/reset-password', { password, passwordConfirmation: password })
    const { response } = await signIn(email, { visit: owner, secret: password })
    assertRedirect(assert, response, INVITATION)
    await answerTo(owner, invitation, 'accept')
    assert.lengthOf(await membersIn(household), 2)
    assertRedirect(assert, await stranger(NOTICE), '/login')
    assert.lengthOf(await EmailToken.all(), 0)
  })
})

test.group('Answering without the link', (group) => {
  takenBack(group)

  test('works on the page for someone without a household', async ({ assert }) => {
    const { household, invitation } = await family()
    const person = await guest()
    const visit = await signedIn(person)

    const setup = await inertiaPage(visit, SETUP)
    const [shown, ...others] = setup.props.invitations as { id: number; household: string }[]
    assert.lengthOf(others, 0)
    assert.equal(shown.id, invitation.id)
    assert.equal(shown.household, 'Family')

    assertRedirect(assert, await answerTo(visit, invitation, 'accept', SETUP), '/dashboard')
    assert.include(await membersIn(household), person.id)
  })

  test('works on the page of another household', async ({ assert }) => {
    const { household, invitation } = await family()
    const { household: home } = await createOtherHousehold('Home')
    const person = await guest({ household: home })
    const visit = await signedIn(person)

    const page = await inertiaPage(visit, PAGE)
    assert.lengthOf(page.props.received as [], 1)
    await answerTo(visit, invitation, 'accept', PAGE)

    const after = await inertiaPage(visit, PAGE)
    assert.equal(after.props.householdId, household.id)
    assert.lengthOf(after.props.received as [], 0)
    assert.lengthOf(await Household.query().where('ownerId', person.id), 0)
  })

  test('is refused for one of someone else like for a missing one', async ({ assert }) => {
    const { household, invitation } = await family()
    const visit = await signedIn(await createPerson({ household: null }))

    const { props } = await inertiaPage(visit, SETUP)
    assert.lengthOf(props.invitations as [], 0)
    for (const id of [invitation.id, 2_147_483_647, '99999999999999999999']) {
      for (const answer of ['accept', 'decline']) {
        const response = await visit(`/invitations/${id}/${answer}`, {}, 'POST', SETUP)
        assertRedirect(assert, response, SETUP)
        const page = await inertiaPage(visit, SETUP)
        assert.equal(page.flash?.error, MISSING)
      }
    }
    assert.lengthOf(await membersIn(household), 1)
    assert.equal(await statusNow(invitation), 'open')
  })

  test('says when the owner cancelled it meanwhile', async ({ assert }) => {
    const { household, invitation } = await family()
    const visit = await signedIn(await guest())
    await inertiaPage(visit, SETUP)
    await cancelInvitation(invitation.id, ownerOf(household))

    assertRedirect(assert, await answerTo(visit, invitation, 'accept', SETUP), SETUP)
    const { flash, props } = await inertiaPage(visit, SETUP)
    assert.equal(flash?.error, 'This invitation was cancelled')
    assert.lengthOf(props.invitations as [], 0)
    assert.lengthOf(await membersIn(household), 1)
  })
})
