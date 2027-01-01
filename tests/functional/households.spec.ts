import User from '#models/user'
import Account from '#models/account'
import Household from '#models/household'
import type { Assert } from '@japa/assert'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import { createHousehold } from '#services/households/household_service'
import { memberOf } from '#middleware/household_middleware'
import { browser, formChoices, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createOtherHousehold, createPerson, enter } from '#tests/helpers/households'
import { invitationsSettled, inviteTo } from '#tests/helpers/invitations'
import { createAccount, createCategory, insertEntry } from '#tests/helpers/ledger'
import { queriesOf } from '#tests/helpers/queries'

const CREATE_PAGE = '/households/create'

/** Of the whole page of a household, with the session, the shared props and all on it */
const MOST_QUERIES = { 'an owner': 11, 'an owner who is alone': 14, 'another member': 11 }

async function signedIn(person: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return visit
}

/** Someone with "Home" and "Office", the last one open, and a tab for them */
async function withTwo() {
  const person = await createPerson()
  const home = await Household.findOrFail(person.currentHouseholdId!)
  const office = await createHousehold({ name: 'Office' }, person)

  return { person, home, office, visit: await signedIn(person) }
}

async function openIdOf({ id }: User) {
  const { currentHouseholdId } = await User.findOrFail(id)
  return currentHouseholdId
}

const bankForm = { type: 'bank', name: 'City', openingBalance: '0' }

/** The page's household and what it says after going back to it */
async function after(visit: Browser, path: string) {
  const { props, flash } = await inertiaPage(visit, path)
  return { householdId: props.householdId, errors: props.errors, flash }
}

/** What a tab of this household gets when Inertia asks for some props of "/accounts" */
async function reloadPart(visit: Browser, householdId: number, only: string) {
  const { version } = (await inertiaPage(visit, '/accounts')) as { version?: string | number }
  visit.page.householdId = householdId
  const response = await visit('/accounts', undefined, 'GET', '/accounts', {
    'x-inertia': 'true',
    'x-inertia-version': String(version ?? ''),
    'x-inertia-partial-component': 'accounts/index',
    'x-inertia-partial-data': only,
  })
  const { props } = (await response.json()) as { props: Record<string, unknown> }

  return props
}

function assertRedirect(assert: Assert, response: Response, to: string) {
  assert.include([302, 303], response.status)
  assert.isTrue(
    response.headers.get('location')?.endsWith(to),
    `${response.headers.get('location')}`
  )
}

test.group('Someone without a household', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('is asked to create one on every page about a household', async ({ assert }) => {
    const visit = await signedIn(await createPerson({ household: null }))

    for (const path of ['/dashboard', '/transactions', '/accounts', '/budgets', '/loans']) {
      assertRedirect(assert, await visit(path), CREATE_PAGE)
    }
    assertRedirect(assert, await visit('/accounts', bankForm), CREATE_PAGE)
    assert.lengthOf(await Account.all(), 0)
  })

  test('gets the shared props of a page without one', async ({ assert }) => {
    const visit = await signedIn(await createPerson({ household: null }))

    for (const path of [CREATE_PAGE, '/notifications']) {
      const { props } = await inertiaPage(visit, path)
      assert.isNull(props.householdId)
      assert.deepEqual(props.households, [])
      assert.equal(props.unreadNotifications, 0)
      assert.property(props, 'push')
    }
  })

  test('can use notifications, push and logout', async ({ assert }) => {
    const visit = await signedIn(await createPerson({ household: null }))

    const unread = await visit('/notifications/unread')
    assert.deepEqual(await unread.json(), { unread: 0 })
    assertRedirect(assert, await visit('/entry-form'), CREATE_PAGE)
    assertRedirect(assert, await visit('/notifications/read', {}), '/notifications/read')
    const key = await visit('/push/key')
    assert.equal(key.status, 200)
    assertRedirect(assert, await visit('/logout', {}), '/login')
  })

  test('creates one, with a cash account, and gets to the dashboard', async ({ assert }) => {
    const person = await createPerson({ household: null, fullName: 'Sagir Khan' })
    const visit = await signedIn(person)
    await visit(CREATE_PAGE)

    assertRedirect(assert, await visit('/households', { name: ' Home ' }), '/dashboard')

    const { props, flash } = await inertiaPage(visit, '/dashboard')
    const household = await Household.findByOrFail('ownerId', person.id)
    assert.equal(flash?.success, 'Created "Home"')
    assert.equal(props.householdId, household.id)
    assert.deepEqual(props.households, [{ id: household.id, name: 'Home' }])
    const [cash, ...others] = await Account.query().where('userId', person.id)
    assert.equal(cash.name, "Sagir's cash")
    assert.lengthOf(others, 0)
  })

  test('is told on the page when they have created as many as they can', async ({ assert }) => {
    const person = await createPerson({ household: null })
    await Household.createMany(
      Array.from({ length: 5 }, (_, at) => ({ name: `Made ${at}`, ownerId: person.id }))
    )
    const visit = await signedIn(person)

    await visit('/households', { name: 'Sixth' }, 'POST', CREATE_PAGE)

    const { errors } = await after(visit, CREATE_PAGE)
    assert.match(errors.household, /^You have created 5 households/)
    assert.lengthOf(await Household.all(), 5)
  })

  test('is told when the name is missing or too long', async ({ assert }) => {
    const visit = await signedIn(await createPerson({ household: null }))

    for (const [name, message] of [
      ['  ', 'Enter a name for the household'],
      ['x'.repeat(101), 'The name must not be longer than 100 characters'],
    ]) {
      await visit('/households', { name }, 'POST', CREATE_PAGE)
      const { errors } = await after(visit, CREATE_PAGE)
      assert.equal(errors.name, message)
    }
    assert.lengthOf(await Household.all(), 0)
  })
})

test.group('Opening another household', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('needs sign-in', async ({ assert }) => {
    const { home } = await withTwo()
    const visit = browser()
    await visit('/login')

    for (const path of ['/households', `/households/${home.id}/open`]) {
      assertRedirect(assert, await visit(path, { name: 'Mine' }), '/login')
    }
    assertRedirect(assert, await visit(CREATE_PAGE), '/login')
    assert.lengthOf(await Household.all(), 2)
  })

  test('shows it on every page from then on', async ({ assert }) => {
    const { visit, person, home, office } = await withTwo()
    const before = await inertiaPage(visit, '/accounts')
    assert.equal(before.props.householdId, office.id)

    assertRedirect(assert, await visit(`/households/${home.id}/open`, {}), '/dashboard')

    const { props, flash } = await inertiaPage(visit, '/dashboard')
    assert.equal(flash?.success, 'Opened "Home"')
    assert.equal(props.householdId, home.id)
    assert.deepEqual(props.households, [
      { id: home.id, name: 'Home' },
      { id: office.id, name: 'Office' },
    ])
    assert.equal(await openIdOf(person), home.id)
  })

  test('is refused for one they do not belong to, without naming it', async ({ assert }) => {
    const { visit, person, office } = await withTwo()
    const { household } = await createOtherHousehold('Secret')

    for (const id of [household.id, 2_147_483_647, '99999999999999999999']) {
      assertRedirect(assert, await visit(`/households/${id}/open`, {}), '/dashboard')
      const page = await inertiaPage(visit, '/dashboard')
      assert.equal(page.flash?.error, 'You do not belong to this household')
      assert.notInclude(JSON.stringify(page), 'Secret')
    }
    assert.equal(await openIdOf(person), office.id)
  })

  test('has its history encrypted, so that it can be cleared', async ({ assert }) => {
    const { visit } = await withTwo()
    const isEncrypted = async (headers: Record<string, string>) => {
      const response = await visit('/dashboard', undefined, 'GET', '/dashboard', headers)
      const html = await response.text()
      return html.includes('"encryptHistory":true')
    }

    assert.isTrue(await isEncrypted({}))
    assert.isTrue(
      await isEncrypted({ 'x-forwarded-host': 'example.com', 'x-forwarded-proto': 'https' })
    )
    // Browsers cannot encrypt here, and Inertia would show an empty page
    assert.isFalse(await isEncrypted({ 'x-forwarded-host': '192.168.0.10:3333' }))
  })
})

test.group('A page of a household that is no longer open', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  /** A tab on a page of "Office", after "Home" was opened in another one */
  async function stale(path = '/accounts') {
    const two = await withTwo()
    await inertiaPage(two.visit, path)
    const other = await signedIn(two.person)
    await other(`/households/${two.home.id}/open`, {})

    return { ...two, other }
  }

  test('cannot save, and stays as it is with an error for its form', async ({ assert }) => {
    const { visit, office } = await stale()

    const refused = await visit('/accounts', bankForm)

    assertRedirect(assert, refused, '/accounts')
    assert.lengthOf(await Account.query().where('name', 'City'), 0)
    // The page keeps its household, so that a second try is refused as well
    const page = await after(visit, '/accounts')
    assert.match(page.errors.household, /Another household was opened .* Reload the page/)
    assert.equal(page.flash?.error, page.errors.household)
    assert.equal(page.householdId, office.id)

    await visit('/accounts', bankForm)
    assert.lengthOf(await Account.query().where('name', 'City'), 0)
  })

  test('cannot change, delete or upload anything', async ({ assert }) => {
    const { visit, person } = await stale()
    const account = await createAccount({ name: 'Bank', userId: person.id })
    const category = await createCategory({ name: 'Food' })
    const upload = new FormData()
    upload.append('type', 'expense')

    await visit(`/accounts/${account.id}`, { ...bankForm }, 'PUT')
    await visit(`/accounts/${account.id}`, {}, 'DELETE')
    await visit(`/accounts/${account.id}/archive`, {})
    await visit(`/categories/${category.id}`, {}, 'DELETE')
    const uploaded = await visit('/transactions', upload)

    assertRedirect(assert, uploaded, '/transactions')
    await account.refresh()
    await category.refresh()
    assert.equal(account.name, 'Bank')
    assert.isNull(account.archivedAt)
  })

  test('can save again after a reload', async ({ assert }) => {
    const { visit, home } = await stale()
    await visit('/accounts', bankForm)
    await inertiaPage(visit, '/accounts')

    const reloaded = await after(visit, '/accounts')
    await visit('/accounts', bankForm)

    assert.equal(reloaded.householdId, home.id)
    assert.lengthOf(await Account.query().where('name', 'City'), 1)
  })

  test('keeps its household when only a part of it is loaded again', async ({ assert }) => {
    const { visit, home, office } = await stale()

    for (const { id } of [home, office]) {
      const props = await reloadPart(visit, id, 'householdId,accounts')
      assert.equal(props.householdId, id)
      assert.property(props, 'accounts')
    }

    // Unless asked for, so that the browser goes on with the one it has
    assert.notProperty(await reloadPart(visit, office.id, 'accounts'), 'householdId')
  })

  test('offers in its forms what its own household has', async ({ assert }) => {
    const { visit, home, office } = await stale()
    for (const { id: householdId } of [home, office]) {
      await createCategory({ name: `Of ${householdId}`, householdId })
    }

    for (const { id } of [home, office]) {
      visit.page.householdId = id
      const { categories } = await formChoices(visit)
      const names = categories.map(({ name }) => name).filter((name) => name.startsWith('Of '))
      assert.deepEqual(names, [`Of ${id}`])
    }
  })

  test('is no way into a household of others', async ({ assert }) => {
    const { visit, home } = await stale()
    const { household } = await createOtherHousehold('Secret')
    await createCategory({ name: 'Of others', householdId: household.id })

    visit.page.householdId = household.id
    const { categories } = await formChoices(visit)
    assert.notInclude(
      categories.map(({ name }) => name),
      'Of others'
    )

    visit.page.householdId = household.id
    await visit('/accounts', bankForm)

    const page = await after(visit, '/accounts')
    assert.equal(page.householdId, home.id)
    assert.lengthOf(await Account.query().where('name', 'City'), 0)
  })

  test('stays there when its session had ended too', async ({ assert }) => {
    const { visit, office } = await stale()
    visit.cookies.delete('XSRF-TOKEN')

    await visit('/accounts', bankForm)

    const page = await after(visit, '/accounts')
    assert.property(page.errors, 'expired')
    assert.equal(page.householdId, office.id)
    await visit('/accounts', bankForm)
    assert.lengthOf(await Account.query().where('name', 'City'), 0)
  })

  test('a change that names no household is refused as well', async ({ assert }) => {
    const visit = await signedIn(await createPerson())
    for (const id of [undefined, Number.NaN]) {
      visit.page.householdId = id
      await visit('/accounts', bankForm)

      const { errors } = await after(visit, '/accounts')
      assert.match(errors.household, /This page is out of date/)
    }
    assert.lengthOf(await Account.query().where('name', 'City'), 0)
  })

  test('can still open a household and log out', async ({ assert }) => {
    const { visit, person, office } = await stale()

    await visit(`/households/${office.id}/open`, {})
    assert.equal(await openIdOf(person), office.id)
    assertRedirect(assert, await visit('/logout', {}), '/login')
  })
})

test.group('The household middleware', () => {
  test('guards every signed-in route but those that work without one', ({ assert }) => {
    const open: string[] = []
    for (const route of router.toJSON().root) {
      const names = [...route.middleware.all()].map((one) => ('name' in one ? one.name : ''))
      const needsSignIn = names.some((name) => name === 'auth' || name === 'liveAuth')
      if (needsSignIn && !names.includes('household')) {
        open.push(`${route.methods.filter((method) => method !== 'HEAD').join()} ${route.pattern}`)
      }
    }

    // Think twice before adding to this list: nothing here may touch household data
    assert.sameMembers(open, [
      'GET /notifications/unread',
      'GET /verify-email',
      'POST /verify-email',
      'POST /verify-email/confirm',
      'POST /logout',
      // Over all of the person's households, with checks of its own
      'GET /account',
      'POST /account/delete',
      'GET /households/create',
      'POST /households',
      'POST /households/:id/open',
      'POST /invitations/:id/accept',
      'POST /invitations/:id/decline',
      'GET /notifications',
      'POST /notifications/read',
      'POST /notifications/:id/open',
      'POST /notifications/:id/read',
      'GET /push/key',
      'POST /push/subscription',
      'DELETE /push/subscription',
      'POST /push/test',
      'GET /__transmit/events',
      'POST /__transmit/subscribe',
      'POST /__transmit/unsubscribe',
    ])
  })

  test('a route without it has no member', async ({ assert }) => {
    const ctx = await testUtils.createHttpContext()

    assert.throws(() => memberOf(ctx), 'This route needs the "household" middleware')
    ctx.member = { id: 1, householdId: 2 }
    assert.deepEqual(memberOf(ctx), { id: 1, householdId: 2 })
  })
})

test.group('The page of a household, the number of queries', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.teardown(() => invitationsSettled())

  test('{$self} needs no more of them for a household with more in it')
    .with(['an owner', 'an owner who is alone', 'another member'] as const)
    .run(async ({ assert }, who) => {
      const owner = await createPerson({ household: null })
      const home = await createHousehold({ name: 'Home' }, owner)
      const other = await createPerson({ household: null })
      if (who !== 'an owner who is alone') await enter(other, home)
      const person = who === 'another member' ? other : owner
      const { id: categoryId } = await createCategory({ name: 'Food', householdId: home.id })

      const add = async (name: string) => {
        await inviteTo(home, `${name}@example.com`)
        const elsewhere = await createOtherHousehold(name)
        await inviteTo(elsewhere.household, person.email)
        const { id: fromAccountId } = await createAccount({ name, userId: person.id })
        await insertEntry({
          ...{ type: 'expense', amount: 900, fromAccountId, createdBy: person.id },
          ...{ householdId: home.id, date: '2026-01-01', categoryId },
        })
        if (who === 'an owner who is alone') return
        await enter(await createPerson({ household: null, fullName: name }), home)
      }
      const visit = await signedIn(person)
      const count = async () => {
        let props: Record<string, unknown> = {}
        const queries = await queriesOf(async () => {
          ;({ props } = await inertiaPage(visit, '/household'))
        })
        return { queries, props }
      }

      await add('first')
      const before = await count()
      for (const name of ['second', 'third']) await add(name)
      const { queries, props } = await count()

      assert.lengthOf(props.received as unknown[], 3)
      assert.lengthOf(props.members as unknown[], who === 'an owner who is alone' ? 1 : 5)
      assert.equal(props.deleting !== null, who === 'an owner who is alone')
      assert.equal(props.leaving !== null, who === 'another member')
      assert.equal(props.invitations !== null, who !== 'another member')
      assert.equal(queries.length, before.queries.length)
      // Each is a trip to the database. Before raising this, see if one can go
      assert.isAtMost(queries.length, MOST_QUERIES[who], queries.join('\n@@'))
    })
})
