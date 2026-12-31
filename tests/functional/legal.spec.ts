import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { MAX_ACCOUNTS } from '#services/accounts/account_service'
import { MAX_HOUSEHOLD_STORAGE } from '#services/attachments/attachment_rules'
import { createHousehold, MAX_HOUSEHOLDS } from '#services/households/household_service'
import { LEGAL_DETAILS } from '#services/system/legal'
import { fakePushService } from '#tests/helpers/push'
import { createPerson } from '#tests/helpers/households'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'

const PAGES = [
  { path: '/terms', component: 'legal/terms' },
  { path: '/privacy', component: 'legal/privacy' },
]

/** What the pages add to the props that every page has */
const OWN_PROPS = ['changedOn', 'details', 'limits']

async function signedIn(email: string) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password' })
  return visit
}

const PEOPLE: { who: string; as: () => Promise<Browser> }[] = [
  { who: 'a stranger', as: async () => browser() },
  {
    who: 'someone who has not confirmed their address',
    as: async () => {
      await createPerson({ email: 'new@example.com', emailVerifiedAt: null })
      return signedIn('new@example.com')
    },
  },
  {
    who: 'someone without a household',
    as: async () => {
      await createPerson({ email: 'alone@example.com' })
      return signedIn('alone@example.com')
    },
  },
  {
    who: 'a member of a household',
    as: async () => {
      const person = await createPerson({ email: 'member@example.com' })
      await createHousehold({ name: 'Home' }, person)
      return signedIn('member@example.com')
    },
  },
]

test.group('Terms and privacy pages', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  for (const { who, as } of PEOPLE) {
    test(`open for ${who}, with no more about them than any page`, async ({ assert }) => {
      const visit = await as()
      // A page of their own, or of anyone, for what every page has
      const home = await visit('/')
      let next = home.headers.get('location') ?? '/login'
      let response = await visit(next)
      while (response.status === 302) {
        next = response.headers.get('location')!
        response = await visit(next)
      }
      const { props } = await inertiaPage(visit, next)
      const shared = Object.keys(props)

      for (const { path, component } of PAGES) {
        const page = await inertiaPage(visit, path)

        assert.equal(page.component, component)
        for (const name of OWN_PROPS) assert.property(page.props, name)
        const more = Object.keys(page.props).filter((name) => !shared.includes(name))
        assert.includeMembers(OWN_PROPS, more, path)
      }
    })
  }

  test('state the limits that the app enforces', async ({ assert }) => {
    const { props } = await inertiaPage(browser(), '/terms')

    assert.deepInclude(props.limits, {
      households: MAX_HOUSEHOLDS,
      accounts: MAX_ACCOUNTS,
      householdStorageMb: MAX_HOUSEHOLD_STORAGE / (1024 * 1024),
    })
    assert.deepEqual(props.details, LEGAL_DETAILS)
  })

  // The privacy page names these cookies and how long they last
  test('name the cookies the app sets, with their lifetimes', async ({ assert, cleanup }) => {
    const push = await fakePushService(cleanup)
    await createPerson({ email: 'cookie@example.com' })
    const visit = browser()
    const set = new Map<string, number>()
    const note = (response: Response) => {
      for (const cookie of response.headers.getSetCookie()) {
        const maxAge = Number(cookie.match(/Max-Age=(\d+)/i)?.[1])
        if (maxAge > 0) set.set(cookie.split('=')[0], maxAge)
      }
    }

    note(await visit('/login'))
    note(
      await visit('/login', {
        email: 'cookie@example.com',
        password: 'password',
        remember: 'on',
      })
    )
    note(await visit('/push/subscription', push.device().subscription as never))

    const hour = 3600
    assert.deepEqual(Object.fromEntries(set), {
      'adonis-session': 2 * hour,
      'XSRF-TOKEN': 2 * hour,
      'remember_web': 30 * 24 * hour,
      'push_device': 400 * 24 * hour,
    })
  })
})
