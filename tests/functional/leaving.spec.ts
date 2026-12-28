import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Invitation from '#models/invitation'
import User from '#models/user'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { alertTitle, type AlertMessage } from '#services/alert_text'
import { baseUrl, browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { family, type Family } from '#tests/helpers/former_member'
import { createOtherHousehold, createPerson, enter } from '#tests/helpers/households'
import { invitationsSettled, inviteTo } from '#tests/helpers/invitations'
import { takingBack } from '#tests/helpers/private_household'
import { forgetMails } from '#tests/helpers/mail'

const PAGE = '/household'
const SETUP = '/households/create'
const LEAVE = '/household/leave'
const MISSING = 2_000_000_000
const NO_MEMBER = 'This person is not in this household'

/** Every page that needs a household */
const PAGES = [
  ...['/dashboard', '/reports', '/transactions', '/accounts', '/scheduled', '/loans'],
  ...['/budgets', '/categories', PAGE],
]

async function login({ email }: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password' })
  return visit
}

const locationOf = (response: Response) =>
  response.headers.get('location')?.replace(baseUrl(), '') ?? null

const post = (visit: Browser, path: string) => visit(path, {}, 'POST', PAGE)

/** Where a button leads, and what the page there says */
async function press(visit: Browser, path: string) {
  const location = locationOf(await post(visit, path))
  const { flash, props } = await inertiaPage(visit, location!)
  return { location, flash, errors: props.errors }
}

const remove = ({ id }: { id: number }) => `/household/members/${id}/remove`
const passOn = ({ id }: { id: number }) => `/household/members/${id}/pass-on`

const isCurrent = async ({ id: userId }: User, { id: householdId }: Household) => {
  const row = await HouseholdMember.query().where({ userId, householdId }).first()
  return row !== null && row.leftAt === null
}
const ownerIdOf = async ({ id }: Household) => {
  const { ownerId } = await Household.findOrFail(id)
  return ownerId
}

test.group('Leaving, removing and passing on', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    forgetMails()
    return limiter.clear(['memory'])
  })
  group.each.setup(() => () => invitationsSettled())
  group.each.timeout(30_000)

  let home: Family
  group.each.setup(async () => {
    home = await family()
  })

  async function assertAllPagesWork(assert: Assert, visit: Browser, { id }: Household) {
    for (const path of PAGES) {
      const { props } = await inertiaPage(visit, path)
      assert.equal(props.householdId, id, path)
    }
  }

  test('a member leaves, and another household of theirs opens', async ({ assert }) => {
    const { ben, household } = home
    const { household: office } = await createOtherHousehold('Office')
    await enter(ben, office)
    const visit = await login(ben)
    await post(visit, `/households/${household.id}/open`)
    const { props } = await inertiaPage(visit, PAGE)
    assert.equal(props.householdId, household.id)

    const response = await post(visit, LEAVE)
    assert.equal(locationOf(response), '/dashboard')
    const page = (await inertiaPage(visit, '/dashboard')) as Awaited<
      ReturnType<typeof inertiaPage>
    > & { clearHistory?: boolean }

    assert.equal(page.flash?.success, 'You left "Family"')
    assert.isTrue(page.clearHistory)
    assert.equal(page.props.householdId, office.id)
    assert.deepEqual(page.props.households, [{ id: office.id, name: 'Office' }])
    await assertAllPagesWork(assert, visit, office)
  })

  test('without another household they get to the page that creates one', async ({ assert }) => {
    const { ben, household } = home
    const visit = await login(ben)
    await inertiaPage(visit, PAGE)

    assert.equal(locationOf(await post(visit, LEAVE)), '/dashboard')
    assert.equal(locationOf(await visit('/dashboard')), SETUP)
    const page = (await inertiaPage(visit, SETUP)) as Awaited<ReturnType<typeof inertiaPage>> & {
      clearHistory?: boolean
    }
    assert.equal(page.flash?.success, 'You left "Family"')
    assert.isTrue(page.clearHistory)
    assert.isNull(page.props.householdId)

    for (const path of PAGES) assert.equal(locationOf(await visit(path)), SETUP, path)
    for (const path of ['/notifications', SETUP]) await inertiaPage(visit, path)
    await visit('/households', { name: 'Mine' }, 'POST', SETUP)
    const mine = await Household.findByOrFail('ownerId', ben.id)
    await assertAllPagesWork(assert, visit, mine)
    assert.isFalse(await isCurrent(ben, household))
  })

  test('an open tab of the household that they lost is told so', async ({ assert }) => {
    const { ann, ben, household } = home
    const { household: office } = await createOtherHousehold('Office')
    await enter(ben, office)
    await ben.merge({ currentHouseholdId: household.id }).save()
    const visit = await login(ben)
    await inertiaPage(visit, '/accounts')
    const owner = await login(ann)
    await inertiaPage(owner, PAGE)
    await press(owner, remove(ben))

    const form = { type: 'bank', name: 'City', openingBalance: '0' }
    assert.equal(locationOf(await visit('/accounts', form)), '/accounts')
    const { flash, props } = await inertiaPage(visit, '/accounts')
    assert.match(flash!.error, /^You are no longer in the household of this page, so nothing/)
    assert.property(props.errors, 'household')
    assert.equal(props.householdId, office.id)

    // Nor does an old tab make them leave the household that is open now
    visit.page.householdId = household.id
    await post(visit, LEAVE)
    assert.isTrue(await isCurrent(ben, office))
  })

  test('an open tab of someone without another household says it too', async ({ assert }) => {
    const { ann, ben } = home
    const visit = await login(ben)
    await inertiaPage(visit, PAGE)
    const owner = await login(ann)
    await inertiaPage(owner, PAGE)
    await press(owner, remove(ben))

    const form = { type: 'bank', name: 'City', openingBalance: '0' }
    assert.equal(locationOf(await visit('/accounts', form)), SETUP)
    const { flash } = await inertiaPage(visit, SETUP)
    assert.match(flash!.error, /^You are no longer in the household of this page/)

    // Nothing is said about a household that was never theirs
    const { household: office } = await createOtherHousehold('Office')
    visit.page.householdId = office.id
    await visit('/accounts', form)
    const { flash: after } = await inertiaPage(visit, SETUP)
    assert.isUndefined(after?.error)
  })

  /** What an open "/household" page gets when it asks for its props again */
  async function reload(visit: Browser) {
    const { version } = await inertiaPage(visit, PAGE)
    return async () => {
      const response = await visit(PAGE, undefined, 'GET', PAGE, {
        'x-inertia': 'true',
        'x-inertia-version': version,
        'x-inertia-partial-component': 'households/show',
        'x-inertia-partial-data': 'householdId,members,ownerId,leaving,deleting,invitations',
      })
      const { props } = (await response.json()) as { props: Record<string, unknown> }
      return props
    }
  }

  test('an open page learns of another owner and of other members', async ({ assert }) => {
    const { ann, ben, cat, household } = home
    const [owner, his] = [await login(ann), await login(ben)]
    const theirs = await reload(his)
    const before = await theirs()
    assert.deepInclude(before, { ownerId: ann.id, deleting: null, invitations: null })

    await inertiaPage(owner, PAGE)
    await press(owner, passOn(ben))
    await post(owner, LEAVE)
    const after = await theirs()
    assert.deepInclude(after, { ownerId: ben.id, leaving: null, deleting: null })
    assert.lengthOf(after.members as object[], 2)

    await inertiaPage(his, PAGE)
    await press(his, remove(cat))
    const alone = await theirs()
    assert.isNotNull(alone.deleting)
    assert.equal(alone.householdId, household.id)
  })

  test('an open page of someone who was removed goes to their other household', async ({
    assert,
  }) => {
    const { ann, ben, household } = home
    const { household: office } = await createOtherHousehold('Office')
    await enter(ben, office)
    await ben.merge({ currentHouseholdId: household.id }).save()
    const visit = await login(ben)
    const again = await reload(visit)
    const owner = await login(ann)
    await inertiaPage(owner, PAGE)
    await press(owner, remove(ben))

    // With the household of what it now shows, never that under the name of the old one
    const props = await again()
    assert.equal(props.householdId, office.id)
    assert.notInclude(JSON.stringify(props), ann.email)
  })

  test('someone who is alone is not told to pass it on to remove themselves', async ({
    assert,
  }) => {
    const { ann, ben, cat } = home
    const owner = await login(ann)
    await inertiaPage(owner, PAGE)

    const before = await press(owner, remove(ann))
    assert.match(before.flash!.error, /Pass the household on first/)
    for (const person of [ben, cat]) await press(owner, remove(person))
    const after = await press(owner, remove(ann))
    assert.match(after.flash!.error, /only member of this household, so you can delete it instead$/)
  })

  test('the owner is told to pass it on first', async ({ assert }) => {
    const { ann, household } = home
    const visit = await login(ann)
    await inertiaPage(visit, PAGE)

    const { location, flash } = await press(visit, LEAVE)

    assert.equal(location, PAGE)
    assert.match(flash!.error, /cannot leave it. Pass it on to another member first$/)
    assert.isTrue(await isCurrent(ann, household))
  })

  test('the owner removes someone, who can come back by a new invitation', async ({ assert }) => {
    const { ann, ben, household } = home
    const visit = await login(ann)
    await inertiaPage(visit, PAGE)

    const { location, flash } = await press(visit, remove(ben))
    assert.equal(location, PAGE)
    assert.equal(flash?.success, 'Removed Ben from "Family"')
    const { props } = await inertiaPage(visit, PAGE)
    assert.notInclude(
      (props.members as { id: number }[]).map(({ id }) => id),
      ben.id
    )

    const theirs = await login(ben)
    assert.equal(locationOf(await theirs('/dashboard')), SETUP)
    await visit('/invitations', { email: ben.email }, 'POST', PAGE)
    await invitationsSettled()
    const invitation = await Invitation.findByOrFail('email', ben.email)
    await theirs(`/invitations/${invitation.id}/accept`, {}, 'POST', SETUP)
    await assertAllPagesWork(assert, theirs, household)
    assert.lengthOf(
      await HouseholdMember.query().where({ userId: ben.id, householdId: household.id }),
      1
    )
  })

  test('nobody but a current member can be removed or get it', async ({ assert }) => {
    const { ann, ben, cat, household } = home
    const { owner: stranger } = await createOtherHousehold('Office')
    const visit = await login(ann)
    await inertiaPage(visit, PAGE)
    await press(visit, remove(ben))

    for (const path of [remove, passOn]) {
      const answers = []
      for (const id of [MISSING, ben.id, stranger.id, 0, 99_999_999_999_999]) {
        answers.push(await takingBack(() => press(visit, path({ id }))))
      }
      for (const answer of answers) assert.deepEqual(answer, answers[0])
      assert.equal(answers[0].flash?.error, NO_MEMBER)
      const { status } = await post(visit, path({ id: 'x' as never }))
      assert.equal(status, 404)
    }
    assert.isTrue(await isCurrent(cat, household))
    assert.equal(await ownerIdOf(household), ann.id)
  })

  test('another member can do neither', async ({ assert }) => {
    const { ann, ben, cat, household } = home
    const visit = await login(ben)
    await inertiaPage(visit, PAGE)

    for (const person of [ann, ben, cat, { id: MISSING }]) {
      const removing = await press(visit, remove(person))
      assert.equal(removing.flash?.error, 'Only the owner of this household can remove others')
      const passing = await press(visit, passOn(person))
      assert.equal(passing.flash?.error, 'Only the owner of this household can pass it on')
    }
    for (const person of [ann, ben, cat]) assert.isTrue(await isCurrent(person, household))
    assert.equal(await ownerIdOf(household), ann.id)
  })

  test('needs sign-in and a confirmed address', async ({ assert }) => {
    const { ben, cat, household } = home
    const guest = browser()
    await guest('/login')
    const visit = await login(ben)
    await inertiaPage(visit, PAGE)
    await User.query().where('id', ben.id).update({ emailVerifiedAt: null })

    for (const path of [LEAVE, remove(cat), passOn(cat)]) {
      assert.equal(locationOf(await post(guest, path)), '/login')
      assert.equal(locationOf(await post(visit, path)), '/verify-email')
    }
    for (const person of [ben, cat]) assert.isTrue(await isCurrent(person, household))
  })

  test('tells only the person themselves what leaving would hide', async ({ assert }) => {
    const { ann, ben, cat } = home
    const [owner, his, hers] = [await login(ann), await login(ben), await login(cat)]
    const leavingOf = async (visit: Browser) => {
      const { props } = await inertiaPage(visit, PAGE)
      return props.leaving
    }

    // His loan on his own account, and the one from before the app
    assert.deepEqual(await leavingOf(his), { hiddenLoans: 2, hasScheduledCosts: true })
    assert.deepEqual(await leavingOf(hers), { hiddenLoans: 0, hasScheduledCosts: false })
    const { props } = await inertiaPage(owner, PAGE)
    assert.isNull(props.leaving)
    assert.notInclude(JSON.stringify(props), 'hiddenLoans')
    // Neither do the members say it
    assert.sameMembers(Object.keys((props.members as object[])[0]), [
      ...['id', 'fullName', 'email', 'createdAt', 'updatedAt', 'initials'],
    ])

    // The answer is the same for someone with hidden loans as for someone without
    const [first, second] = [await press(owner, remove(ben)), await press(owner, remove(cat))]
    const words = JSON.stringify(first).replace('Ben', 'Cat')
    assert.equal(words, JSON.stringify(second))
  })

  test('the owner passes it on, with the invitations', async ({ assert }) => {
    const { ann, ben, household } = home
    const guest = await createPerson({
      ...{ household: null, fullName: 'Gita', email: 'gita@example.com' },
    })
    const invitation = await inviteTo(household, guest.email)
    const [before, after] = [await login(ann), await login(ben)]
    await inertiaPage(before, PAGE)

    const { location, flash } = await press(before, passOn(ben))
    assert.equal(location, PAGE)
    assert.equal(flash?.success, 'Passed "Family" on to Ben')

    const seen = async (visit: Browser) => {
      const { props } = await inertiaPage(visit, PAGE)
      const { ownerId, invitations, leaving } = props
      return { ownerId, invitations, leaving, share: 'storageShare' in props }
    }
    const old = await seen(before)
    // Rent is no longer paid from an account of hers, and never was
    assert.deepEqual(old, {
      ...{ ownerId: ben.id, invitations: null, share: false },
      leaving: { hiddenLoans: 0, hasScheduledCosts: true },
    })
    const now = await seen(after)
    assert.deepInclude(now, { ownerId: ben.id, leaving: null, share: true })
    assert.lengthOf(now.invitations as object[], 1)

    for (const action of ['resend', 'cancel']) {
      const refused = await press(before, `/invitations/${invitation.id}/${action}`)
      assert.equal(refused.flash?.error, 'Only the owner of this household can invite others')
    }
    const theirs = await login(guest)
    await theirs(`/invitations/${invitation.id}/accept`, {}, 'POST', SETUP)
    await invitationsSettled()
    assert.isTrue(await isCurrent(guest, household))
    const titles = async (visit: Browser) => {
      const { props } = await inertiaPage(visit, '/notifications')
      return (props.notifications as { alert: AlertMessage }[]).map(({ alert }) =>
        alertTitle(alert)
      )
    }
    assert.deepEqual(await titles(before), [])
    assert.deepEqual(await titles(after), ['Gita joined "Family"'])

    // She is a member like any other now
    assert.equal(locationOf(await post(before, LEAVE)), '/dashboard')
    assert.isFalse(await isCurrent(ann, household))
  })
})
