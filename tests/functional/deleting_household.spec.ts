import type Account from '#models/account'
import Household from '#models/household'
import type User from '#models/user'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { eraseHousehold } from '#services/households/household_deletion_service'
import { lockHousehold } from '#services/households/household_service'
import { today } from '#utils/dates'
import { MAX_AMOUNT } from '#shared/money'
import { baseUrl, browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { family, type Family } from '#tests/helpers/former_member'
import { createOtherHousehold, enter, leave } from '#tests/helpers/households'
import { invitationsSettled, inviteTo } from '#tests/helpers/invitations'
import { waitForLocks } from '#tests/helpers/ledger'
import { forgetMails } from '#tests/helpers/mail'

const PAGE = '/household'
const SETUP = '/households/create'
const DELETE = '/household/delete'

async function login({ email }: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password' })
  return visit
}

const locationOf = (response: Response) =>
  response.headers.get('location')?.replace(baseUrl(), '') ?? null

/** Sends the form, and gives the page that it leads to */
async function send(visit: Browser, body: Record<string, string>) {
  const location = locationOf(await visit(DELETE, body, 'POST', PAGE))
  const page = (await inertiaPage(visit, location!)) as Awaited<ReturnType<typeof inertiaPage>> & {
    clearHistory?: boolean
  }
  return { location, page, errors: page.props.errors }
}

const isThere = async ({ id }: Household) => (await Household.find(id)) !== null

test.group('Deleting a household, by its page', (group) => {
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

  async function alone() {
    await leave(home.asBen)
    await leave(home.asCat)
  }

  test('the owner deletes it, and another household of theirs opens', async ({ assert }) => {
    const { ann, household } = home
    const { household: office } = await createOtherHousehold('Office')
    await enter(ann, office)
    await ann.merge({ currentHouseholdId: household.id }).save()
    await alone()
    const visit = await login(ann)
    await inertiaPage(visit, PAGE)

    const { location, page } = await send(visit, { name: ' family ' })

    assert.equal(location, '/dashboard')
    assert.equal(page.flash?.success, 'Deleted "Family"')
    assert.isTrue(page.clearHistory)
    assert.equal(page.props.householdId, office.id)
    assert.deepEqual(page.props.households, [{ id: office.id, name: 'Office' }])
    assert.isFalse(await isThere(household))

    // An old tab of it changes nothing in the one that is open now
    visit.page.householdId = household.id
    const again = await send(visit, { name: 'Office' })
    assert.match(again.errors.household, /^Another household was opened/)
    assert.isTrue(await isThere(office))
  })

  test('without another one they get to the page that creates one', async ({ assert }) => {
    const { ann } = home
    await alone()
    const visit = await login(ann)
    await inertiaPage(visit, PAGE)

    await visit(DELETE, { name: 'Family' }, 'POST', PAGE)
    assert.equal(locationOf(await visit('/dashboard')), SETUP)
    const { flash, props } = await inertiaPage(visit, SETUP)
    assert.equal(flash?.success, 'Deleted "Family"')
    assert.isNull(props.householdId)
  })

  test('says next to the field what is wrong', async ({ assert }) => {
    const { ann, ben, household, asCat, asBen } = home
    const [owner, member] = [await login(ann), await login(ben)]
    for (const visit of [owner, member]) await inertiaPage(visit, PAGE)

    const others = await send(owner, { name: 'Family' })
    assert.equal(others.location, PAGE)
    assert.deepEqual(others.errors, {
      household:
        'There are other members in this household. Remove them first, or pass it on to one of them',
    })
    const theirs = await send(member, { name: 'Family' })
    assert.deepEqual(theirs.errors, {
      household: 'Only the owner of this household can delete it',
    })

    await leave(asBen)
    await leave(asCat)
    for (const [body, message] of [
      [{}, 'Type the name of the household'],
      [{ name: '  ' }, 'Type the name of the household'],
      [{ name: 'Famly' }, 'This is not the name of the household'],
      [{ name: 'x'.repeat(5_000) }, 'This is not the name of the household'],
    ] as [Record<string, string>, string][]) {
      const { location, errors } = await send(owner, body)
      assert.equal(location, PAGE)
      assert.deepEqual(errors, { name: message })
    }
    assert.isTrue(await isThere(household))
  })

  test('shows what goes to an owner who is alone, and to nobody else', async ({ assert }) => {
    const { ann, ben, cat, annBank } = home
    const deletingOf = async (visit: Browser) => {
      const { props } = await inertiaPage(visit, PAGE)
      assert.property(props, 'deleting')
      return props.deleting
    }
    const owner = await login(ann)
    for (const visit of [owner, await login(ben), await login(cat)]) {
      assert.isNull(await deletingOf(visit))
    }

    await alone()
    assert.deepEqual(await deletingOf(owner), {
      accounts: [
        {
          ...{ id: annBank.id, name: 'Ann bank', type: 'bank', archived: false },
          ...{ balance: 88_860, balanceAfter: 90_000 },
        },
      ],
      ...{ entries: 8, files: 0 },
    })
  })

  test('needs sign-in', async ({ assert }) => {
    await alone()
    const guest = browser()
    await guest('/login')
    assert.equal(locationOf(await guest(DELETE, { name: 'Family' }, 'POST', PAGE)), '/login')
    assert.isTrue(await isThere(home.household))
  })

  test('the link of an invitation to it leads to no household', async ({ assert }) => {
    const { ann, household } = home
    const { owner: guest } = await createOtherHousehold('Office')
    const invitation = await inviteTo(household, guest.email)
    await alone()
    const [visit, theirs] = [await login(ann), await login(guest)]
    await inertiaPage(visit, PAGE)
    await visit(DELETE, { name: 'Family' }, 'POST', PAGE)
    assert.isFalse(await isThere(household))

    const answers = []
    for (const id of [invitation.id, 2_000_000_000]) {
      const path = `/invitations/${id}/accept`
      const location = locationOf(await theirs(path, {}, 'POST', PAGE))
      const { flash, props } = await inertiaPage(theirs, location!)
      answers.push({ location, flash, errors: props.errors, received: props.received })
    }
    assert.deepEqual(answers[0], answers[1])
    assert.include(JSON.stringify(answers[0]), 'This invitation does not exist')
  })

  test('an account whose opening balance grew too large can still be renamed', async ({
    assert,
  }) => {
    const { ben, benBank, benCash } = home
    const visit = await login(ben)
    await inertiaPage(visit, PAGE)
    const change = async ({ id }: Account, body: Record<string, string>) => {
      await visit(`/accounts/${id}`, body, 'PUT', '/accounts')
      const { props } = await inertiaPage(visit, '/accounts')
      return props.errors
    }
    const large = 3 * MAX_AMOUNT
    await benBank.merge({ openingBalance: large }).save()
    const form = { name: 'Savings', openingWas: String(large) }

    assert.deepEqual(await change(benBank, { ...form, openingBalance: String(large / 100) }), {})
    await benBank.refresh()
    assert.deepEqual([benBank.name, benBank.openingBalance], ['Savings', large])
    const more = await change(benBank, { ...form, openingBalance: String(large / 100 + 1) })
    assert.deepEqual(more, { openingBalance: 'The amount is too large' })
    // Only for the account that has it
    const other = { name: 'Cash', openingWas: '0', openingBalance: String(large / 100) }
    assert.deepEqual(await change(benCash, other), { openingBalance: 'The amount is too large' })

    // A form from before the balance was changed by something else
    const old = { name: 'Older', openingWas: '5', openingBalance: '7' }
    const errors = await change(benBank, old)
    assert.match(errors.account, /^The opening balance has changed since you opened this/)
  })
})

test.group('A form that is sent while its household is deleted', () => {
  test('is told so in words', async ({ assert, cleanup }) => {
    cleanup(async () => {
      const tables = ['scheduled_items', 'transactions', 'loans', 'accounts', 'households', 'users']
      for (const table of tables) await db.from(table).delete()
    })
    const { ann, asAnn, asBen, asCat, household } = await family()
    await leave(asBen)
    await leave(asCat)
    const visit = await login(ann)
    await inertiaPage(visit, '/loans')

    const client = await db.transaction()
    let response: Response
    try {
      await eraseHousehold(await lockHousehold(asAnn, client), client)
      // Without an account or a category, so only PostgreSQL can refuse it
      const loan = { person: 'Rahim', direction: 'lent', amount: '5', date: today() }
      const sending = visit('/loans', { ...loan, predatesApp: 'true' }, 'POST', '/loans')
      await waitForLocks(1)
      await client.commit()
      response = await sending
    } finally {
      if (!client.isCompleted) await client.rollback()
    }

    assert.equal(response.status, 302)
    assert.equal(locationOf(await visit('/loans')), SETUP)
    const { flash } = await inertiaPage(visit, SETUP)
    assert.equal(flash?.error, 'This household has just been deleted, so nothing was saved.')
    assert.isFalse(await isThere(household))
  }).timeout(30_000)
})
