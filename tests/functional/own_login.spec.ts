import PushSubscription from '#models/push_subscription'
import Household from '#models/household'
import Transaction from '#models/transaction'
import User from '#models/user'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import { SessionCollection } from '@adonisjs/session'
import testUtils from '@adonisjs/core/services/test_utils'
import { today } from '#utils/dates'
import { deleteLogin } from '#services/workflows/login_deletion_service'
import { trackStream } from '#services/system/live_stream_service'
import { FAILURES_PER_EMAIL_AND_IP } from '#services/auth/login_throttle_service'
import { benEverywhere, placesOf } from '#tests/helpers/deleted_login'
import { family, type Family } from '#tests/helpers/former_member'
import {
  baseUrl,
  browser,
  comparableHeaders,
  inertiaPage,
  type Browser,
} from '#tests/helpers/browser'
import { createOtherHousehold, createPerson } from '#tests/helpers/households'
import { invitationsSettled } from '#tests/helpers/invitations'
import { waitForLocks } from '#tests/helpers/ledger'
import { forgetMails, invitationMails, resetMails, verificationMails } from '#tests/helpers/mail'
import { fakePushService } from '#tests/helpers/push'

const PAGE = '/account'
const DELETE = '/account/delete'
const DONE = '/account/deleted'
const SESSION = 'adonis-session'
const REMEMBER = 'remember_web'
const IP = '203.0.113.60'

async function signIn(email: string, fields: Record<string, string> = {}) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password', ...fields })
  return visit
}

const locationOf = (response: Response) =>
  response.headers.get('location')?.replace(baseUrl(), '') ?? null

const send = (visit: Browser, password = 'password') => visit(DELETE, { password }, 'POST', PAGE)

/** Without following it to the page that it leads to */
const isSignedIn = async (visit: Browser) => {
  const response = await visit('/notifications')
  await response.body?.cancel()
  return response.status === 200
}

/** The errors next to the form, after it was refused */
async function refused(assert: Assert, visit: Browser, password?: string) {
  assert.equal(locationOf(await send(visit, password)), PAGE)
  const { props } = await inertiaPage(visit, PAGE)
  return props.errors
}

const sessionsOf = async ({ id }: User) => {
  const sessions = await app.container.make(SessionCollection)
  return sessions.tagged(String(id))
}

test.group('Deleting the own login', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    forgetMails()
    return limiter.clear(['memory'])
  })
  group.each.setup(() => () => invitationsSettled())
  group.each.timeout(30_000)

  test('shows what happens, and then that it is done, once', async ({ assert }) => {
    const { ben, alone, household } = await benEverywhere()
    const visit = await signIn(ben.email)

    const before = await inertiaPage(visit, PAGE)
    assert.equal(before.component, 'account/show')
    assert.containsSubset(before.props.deleting, {
      deletes: [{ id: alone.id, name: 'Alone' }],
      leaves: [{ id: household.id, name: 'Family' }, { name: 'Office' }],
      blockedBy: [],
    })

    assert.equal(locationOf(await send(visit)), DONE)
    const page = (await inertiaPage(visit, DONE)) as Awaited<ReturnType<typeof inertiaPage>> & {
      clearHistory?: boolean
    }
    assert.equal(page.component, 'account/deleted')
    assert.isTrue(page.clearHistory)
    assert.notExists(page.props.user)
    assert.isFalse(await isSignedIn(visit))

    assert.equal(locationOf(await visit(DONE)), '/')
    assert.equal(locationOf(await visit(PAGE)), '/login')
    assert.equal(locationOf(await browser()(DONE)), '/')
    const { deletedAt } = await User.findOrFail(ben.id)
    assert.isNotNull(deletedAt)
  })

  test('signs them out everywhere, and nobody else', async ({ assert, cleanup }) => {
    const push = await fakePushService(cleanup)
    const { ben, ann } = await family()
    const visit = await signIn(ben.email, { remember: 'on' })
    const device = push.device()
    await visit('/push/subscription', device.subscription as never, 'POST', '/notifications')
    const plain = await signIn(ben.email)
    const remembered = await signIn(ben.email, { remember: 'on' })
    const bystander = await signIn(ann.email, { remember: 'on' })
    let closed = false
    trackStream(await User.findOrFail(ben.id), {
      destroy: () => (closed = true),
      once: () => {},
    } as never)

    await send(visit)

    assert.isTrue(closed)
    assert.lengthOf(await sessionsOf(ben), 0)
    assert.lengthOf(await PushSubscription.query().where('userId', ben.id), 0)
    assert.isFalse(visit.cookies.has(REMEMBER))
    assert.isFalse(visit.cookies.has('push_device'))
    assert.isFalse(await isSignedIn(plain))
    remembered.cookies.delete(SESSION)
    assert.isFalse(await isSignedIn(remembered))
    assert.isTrue(await isSignedIn(bystander))
  })

  test('refuses old sessions, also when they cannot be destroyed', async ({ assert, cleanup }) => {
    const { ben } = await family()
    const other = await signIn(ben.email, { remember: 'on' })
    const visit = await signIn(ben.email)
    const { destroy } = SessionCollection.prototype
    SessionCollection.prototype.destroy = async () => {
      throw new Error('Redis is away')
    }
    cleanup(() => void (SessionCollection.prototype.destroy = destroy))

    assert.equal(locationOf(await send(visit)), DONE)

    assert.isNotEmpty(await sessionsOf(ben))
    assert.isFalse(await isSignedIn(other))
    assert.isFalse(other.cookies.has(REMEMBER))
  })

  test('leaves no session to a sign-in that it overtook', async ({ assert, cleanup }) => {
    const { ben } = await family()
    const { email } = ben
    const { verifyCredentials } = User
    User.verifyCredentials = async function (this: typeof User, ...args: [string, string]) {
      const found = await verifyCredentials.apply(this, args)
      // Between the check of the password and the new session
      await deleteLogin(await User.findOrFail(ben.id), 'password', IP)
      return found
    } as typeof verifyCredentials
    cleanup(() => void delete (User as { verifyCredentials?: unknown }).verifyCredentials)

    assert.isFalse(await isSignedIn(await signIn(email)))
  })

  test('works for someone without a household, confirmed or not', async ({ assert }) => {
    for (const emailVerifiedAt of [undefined, null]) {
      const person = await createPerson({
        household: null,
        ...(emailVerifiedAt === null && { emailVerifiedAt }),
      })
      const visit = await signIn(person.email)
      const { props } = await inertiaPage(visit, PAGE)
      assert.deepEqual(props.deleting, { deletes: [], leaves: [], blockedBy: [] })

      assert.equal(locationOf(await send(visit)), DONE)
      const { component } = await inertiaPage(visit, DONE)
      assert.equal(component, 'account/deleted')
      assert.isFalse(await isSignedIn(visit))
    }
  })

  test('tells the page whether it can show the menus of the app', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const member = await createPerson({ household })
    const without = await createPerson({ household: null })
    const unconfirmed = await createPerson({ household, emailVerifiedAt: null })

    const householdIdFor = async ({ email }: User) => {
      const { props } = await inertiaPage(await signIn(email), PAGE)
      return props.householdId
    }

    assert.equal(await householdIdFor(member), household.id)
    assert.isNull(await householdIdFor(without))
    // Not sent at all, so the page takes the plain layout
    assert.isUndefined(await householdIdFor(unconfirmed))
  })

  test('needs the password, and stops guesses with those at the sign-in page', async ({
    assert,
  }) => {
    const { ben } = await family()
    const visit = await signIn(ben.email)

    assert.deepEqual(await refused(assert, visit, ''), { password: 'Enter your password' })
    for (let time = 1; time < FAILURES_PER_EMAIL_AND_IP; time++) {
      const errors = await refused(assert, visit, 'wrong')
      assert.deepEqual(errors, { password: 'This is not your password' })
    }
    await signIn(ben.email, { password: 'wrong' })
    const { form } = await refused(assert, visit)
    assert.match(form, /^Too many attempts, try again in/)
    // And the other way round
    assert.isFalse(await isSignedIn(await signIn(ben.email)))

    assert.isTrue(await isSignedIn(visit))
    const { deletedAt } = await User.findOrFail(ben.id)
    assert.isNull(deletedAt)
  })

  test('is refused in words for the owner of a household with others', async ({ assert }) => {
    const { ann, household } = await family()
    const visit = await signIn(ann.email)

    assert.deepEqual(await refused(assert, visit), {
      household:
        'There are other members in "Family", which you own. Pass it on to one of them or remove them first',
    })
    const { props } = await inertiaPage(visit, PAGE)
    assert.containsSubset(props.deleting, { blockedBy: [{ id: household.id, name: 'Family' }] })
    assert.isTrue(await isSignedIn(visit))
  })

  test('the old address is like one that nobody ever used', async ({ assert }) => {
    const { ben } = await family()
    const { email } = ben
    const { owner } = await createOtherHousehold('Club')
    await deleteLogin(ben, 'password', IP)

    const answers = []
    for (const address of [email, 'nobody@example.com']) {
      const answer = []
      for (const [path, fields] of [
        ['/login', { password: 'password' }],
        ['/forgot-password', {}],
      ] as const) {
        const visit = browser()
        await visit(path)
        const response = await visit(path, { email: address, ...fields })
        const headers = comparableHeaders(response)
        for (const name of ['date', 'x-request-id', 'set-cookie']) delete headers[name]
        const body = await response.text()
        answer.push([response.status, headers, body, await inertiaPage(visit, path)])
      }
      const inviting = await signIn(owner.email)
      await inertiaPage(inviting, '/household')
      const response = await inviting('/invitations', { email: address }, 'POST', '/household')
      await invitationsSettled()
      const { flash, props } = await inertiaPage(inviting, '/household')
      answer.push([response.status, flash, props.errors])
      assert.lengthOf(await resetMails(address), 0)
      assert.lengthOf(await invitationMails(address), 1)
      answers.push(JSON.stringify(answer).replaceAll(address, 'ADDRESS'))
    }

    assert.equal(answers[0], answers[1])
    // Nobody to tell of it in the app
    assert.lengthOf(await db.from('notifications').where('kind', 'invited'), 0)
  })

  test('looks nothing up for it before the answer', async ({ assert, cleanup }) => {
    const { ben } = await family()
    const { email } = ben
    await deleteLogin(ben, 'password', IP)
    const { findBy } = User
    let lookUp!: () => void
    const waiting = new Promise<void>((resolve) => (lookUp = resolve))
    User.findBy = async function (this: typeof User, ...args: unknown[]) {
      await waiting
      return findBy.apply(this, args as Parameters<typeof findBy>)
    } as typeof findBy
    cleanup(() => void delete (User as { findBy?: unknown }).findBy)

    const visit = browser()
    await visit('/forgot-password')
    // Would not return if the request waited for the look-up
    const response = await visit('/forgot-password', { email })
    assert.equal(locationOf(response), '/forgot-password')
    lookUp()
    assert.lengthOf(await resetMails(email), 0)
  })

  test('the address can register again, and gets nothing of before', async ({ assert }) => {
    const { ben } = await benEverywhere()
    const { email, id } = ben
    await send(await signIn(email))

    const visit = browser()
    await visit('/register')
    const password = 'kettle-Moss-4417'
    const fields = { fullName: 'Benedict', email, password, passwordConfirmation: password }
    await visit('/register', fields)

    const person = await User.findByOrFail('email', email)
    assert.notEqual(person.id, id)
    assert.lengthOf(await verificationMails(email), 1)
    const page = await inertiaPage(visit, PAGE)
    assert.deepEqual(page.props.deleting, { deletes: [], leaves: [], blockedBy: [] })
    assert.deepEqual(await placesOf(email), ['email_tokens.email', 'users.email'])
    assert.isFalse(await isSignedIn(await signIn(email)))
  })

  test('nobody who is signed out gets to it', async ({ assert }) => {
    const visit = browser()
    await visit('/login')
    assert.equal(locationOf(await visit(PAGE)), '/login')
    assert.equal(locationOf(await send(visit)), '/login')
  })
})

test.group('A request of someone whose login is just being deleted', (group) => {
  group.each.setup(async () => {
    await limiter.clear(['memory'])
    return async () => {
      await invitationsSettled()
      for (const table of ['scheduled_items', 'transactions', 'loans', 'accounts', 'households']) {
        await db.from(table).delete()
      }
      await db.from('users').delete()
    }
  })
  group.each.timeout(30_000)

  /** What the other device of Ben sends. The app is past its sign-in when he is gone */
  const requests: Record<string, [string, (home: Family) => Record<string, string>]> = {
    'an expense': [
      '/transactions',
      ({ benBank, food }) => ({
        ...{ type: 'expense', amount: '12', date: today(), note: 'Late' },
        ...{ fromAccountId: String(benBank.id), categoryId: String(food.id) },
      }),
    ],
    'an account': ['/accounts', () => ({ type: 'bank', name: 'Late', openingBalance: '5' })],
    'a household': ['/households', () => ({ name: 'Late' })],
  }

  for (const [title, [path, bodyFor]] of Object.entries(requests)) {
    test(`saves nothing, and is no error: ${title}`, async ({ assert }) => {
      const home = await family()
      const { ben, household } = home
      const visit = await signIn(ben.email)
      const other = await signIn(ben.email)
      await inertiaPage(other, '/transactions')

      const client = await db.transaction()
      const running: Promise<Response>[] = []
      try {
        // The last that the deletion locks
        await client.rawQuery('select id from household_members where user_id = ? for share', [
          ben.id,
        ])
        running.push(send(visit))
        await waitForLocks(1)
        running.push(other(path, bodyFor(home), 'POST', '/transactions'))
        await waitForLocks(2)
        await client.commit()
      } finally {
        if (!client.isCompleted) await client.rollback()
      }
      const [deleted, late] = await Promise.all(running)

      assert.equal(locationOf(deleted), DONE)
      assert.isBelow(late.status, 500)
      assert.isFalse(await isSignedIn(other))
      assert.lengthOf(await Transaction.query().where('note', 'Late'), 0)
      assert.lengthOf(await db.from('accounts').where('name', 'Late'), 0)
      assert.isNull(await Household.findBy('name', 'Late'))
      assert.exists(await Household.find(household.id))
    })
  }
})
