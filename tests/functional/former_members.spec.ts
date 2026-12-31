import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import Loan from '#models/loan'
import { today } from '#utils/dates'
import { deleteLogin } from '#services/workflows/login_deletion_service'
import { addRepayment } from '#services/loans/loan_service'
import type User from '#models/user'
import { baseUrl, browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { family, repaying, type Family } from '#tests/helpers/former_member'
import { balancesOf } from '#tests/helpers/household_to_delete'
import { createOtherHousehold, leave } from '#tests/helpers/households'
import { giveAccess, waitForLocks } from '#tests/helpers/ledger'
import { takingBack } from '#tests/helpers/private_household'

/**
 * What the household still has of someone who left. That they themselves see nothing of
 * it any more is in "isolation.spec.ts" and "privacy.spec.ts".
 */

const MISSING = 2_000_000_000
const date = today()
const money = { amount: '1', date, note: '' }

type Request = [method: string, path: string, body?: Record<string, unknown>]

/** Every request that names an account, which is the one with this id */
const requests = ({ food, salary, annBank, forBen, water, loan, repaidToAnn, cat }: Family) => {
  const [from, to] = [String(annBank.id), `${salary.id}`]
  const lending = { ...money, person: 'New', direction: 'lent' }
  const cost = { ...{ name: 'New', amount: '1', frequency: 'monthly', nextDueOn: date } }
  const spending = { ...money, type: 'expense', categoryId: `${food.id}` }

  return (id: number): Request[] => [
    ['POST', '/transactions', { ...spending, fromAccountId: `${id}` }],
    ['POST', '/transactions', { ...money, type: 'income', toAccountId: `${id}`, categoryId: to }],
    [
      'POST',
      '/transactions',
      { ...money, type: 'transfer', fromAccountId: from, toAccountId: `${id}` },
    ],
    ['PUT', `/transactions/${forBen.id}`, { ...spending, fromAccountId: `${id}` }],
    ['POST', '/scheduled', { ...cost, accountId: `${id}`, categoryId: `${food.id}` }],
    ['PUT', `/scheduled/${water.id}`, { ...cost, accountId: `${id}`, categoryId: `${food.id}` }],
    ['POST', `/scheduled/${water.id}/pay`, { ...money, dueOn: date, fromAccountId: `${id}` }],
    ['POST', '/loans', { ...lending, accountId: `${id}` }],
    ['POST', `/loans/${loan.id}/repayments`, { ...money, accountId: `${id}` }],
    ['PUT', `/loans/${loan.id}/repayments/${repaidToAnn.id}`, { ...money, accountId: `${id}` }],
    ['PUT', `/accounts/${id}`, { name: 'New', openingBalance: '1' }],
    ['DELETE', `/accounts/${id}`, {}],
    ['POST', `/accounts/${id}/archive`, {}],
    ['POST', `/accounts/${id}/restore`, {}],
    ['POST', `/accounts/${id}/count`, { countedAmount: '1' }],
    [
      'PUT',
      `/accounts/${id}/access`,
      { people: [{ userId: cat.id, view: true, spend: false, manage: false }] },
    ],
  ]
}

async function login({ email }: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password' })
  return visit
}

/** What someone is told about a change, which is taken back */
async function answerTo(visit: Browser, [method, path, body]: Request) {
  return takingBack(async () => {
    const response = await visit(path, body as Record<string, string>, method, '/household')
    const location = response.headers.get('location')?.replace(baseUrl(), '')
    await response.text()
    if (!location) return { status: response.status }

    const { flash, props } = await inertiaPage(visit, location)
    return { status: response.status, location, flash, errors: props.errors }
  })
}

test.group('Former members', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.timeout(30_000)

  test('their account gives the same answers as one that does not exist', async ({ assert }) => {
    const home = await family()
    const visit = await login(home.ann)
    const to = requests(home)
    const works = await answerTo(visit, to(home.benBank.id)[0])
    assert.include(works.flash?.success, 'Added expense')

    await leave(home.ben)

    const missing = to(MISSING)
    for (const [index, request] of to(home.benBank.id).entries()) {
      const answer = await answerTo(visit, request)
      assert.deepEqual(answer, await answerTo(visit, missing[index]), request.join(' '))
      assert.isUndefined(answer.flash?.success, request.join(' '))
    }

    const list = async (id: number) => {
      const { props } = await inertiaPage(visit, `/transactions?month=all&account=${id}`)
      const { filters, ...rest } = props
      return rest
    }
    const found = await list(home.benBank.id)
    assert.deepEqual(found, await list(MISSING))
    assert.deepEqual(found.entries, [])
  })

  test('a repayment whose loan nobody can open can be deleted from the list', async ({
    assert,
  }) => {
    const { ann, ben, cat, annBank, oldLoan, asBen, loan, ...home } = await family()
    await giveAccess(annBank, cat, { view: true, spend: false, manage: false })
    const wrong = await addRepayment(oldLoan.id, repaying(annBank, 25), asBen)
    const right = await addRepayment(oldLoan.id, repaying(annBank, 5), asBen)
    const visit = await login(ann)
    const catVisit = await login(cat)
    type Shown = { id: number; canOnlyDelete: boolean; canChange: boolean; loan: unknown }
    const shown = async (by: Browser, { id }: { id: number }, path = '/transactions?month=all') => {
      const { props } = await inertiaPage(by, path)
      return (props.entries as Shown[]).find((entry) => entry.id === id)!
    }
    const remove = async (by: Browser, { id }: { id: number }) => {
      await by(`/transactions/${id}`, {}, 'DELETE', '/transactions')
      const { flash } = await inertiaPage(by, '/transactions')
      return String(flash?.error ?? flash?.success)
    }
    const OF_A_LOAN = 'This entry belongs to a loan. Change it from the loan instead'

    // While Ben is there, and after he has only left, he can still do that himself
    assert.include(await shown(visit, wrong), { canChange: true, canOnlyDelete: false, loan: null })
    assert.equal(await remove(visit, wrong), OF_A_LOAN)
    await leave(ben)
    assert.include(await shown(visit, wrong), { canChange: true, canOnlyDelete: false })
    assert.equal(await remove(visit, wrong), OF_A_LOAN)

    await deleteLogin(ben, 'password', '203.0.113.78')

    for (const path of ['/transactions?month=all', '/dashboard']) {
      const entry = await shown(visit, wrong, path)
      assert.include(entry, { canOnlyDelete: true, loan: null })
      assert.notInclude(JSON.stringify(entry), oldLoan.person)
    }
    // Cat sees it too, but may not change anything on the account
    assert.include(await shown(catVisit, wrong), { canChange: false, canOnlyDelete: false })
    assert.match(await remove(catVisit, wrong), /cannot add expenses to "Ann bank"/)
    // Loans that somebody can open are not concerned
    assert.include(await shown(visit, home.repaidToAnn), { canOnlyDelete: false })
    assert.equal(await remove(visit, home.repaidToAnn), OF_A_LOAN)

    const before = await balancesOf([annBank])
    assert.match(await remove(visit, wrong), /^Deleted repayment of ৳0.25$/)
    const after = await balancesOf([annBank])
    assert.equal(after['Ann bank'] - before['Ann bank'], -25)
    assert.exists(await Loan.find(oldLoan.id))
    // And the loan with the last of them
    await remove(visit, right)
    assert.isNull(await Loan.find(oldLoan.id))
    assert.exists(await Loan.find(loan.id))
  })

  test('no page names their account, and only old entries name them', async ({ assert }) => {
    const home = await family()
    const visit = await login(home.ann)
    const seen = async (path: string) => {
      const { props } = await inertiaPage(visit, path)
      return JSON.stringify(props)
    }
    const { loan } = home
    const pages = ['/dashboard', '/reports', '/transactions?month=all', `/loans/${loan.id}`]
    const others = ['/accounts', '/scheduled', '/budgets', '/categories', '/household', '/loans']
    assert.include(await seen('/accounts'), 'Ben bank')

    await leave(home.ben)

    for (const path of [...pages, ...others]) assert.notInclude(await seen(path), 'Ben bank', path)
    for (const path of pages) assert.include(await seen(path), '"Ben"', path)
    for (const path of others) assert.notInclude(await seen(path), 'Ben', path)
  })

  test('the filter of the list names one who has left, and nobody else', async ({ assert }) => {
    const home = await family()
    const { ben, cat } = home
    const visit = await login(home.ann)
    const chosen = async (query: string) => {
      const { props } = await inertiaPage(visit, `/transactions?month=all&${query}`)
      return props.formerChosen
    }
    const nobody = { person: null, for: null }
    // A member is among the choices anyway
    assert.deepEqual(await chosen(`for=${ben.id}&person=${ben.id}`), nobody)

    await leave(ben)
    await leave(cat)
    const named = { id: ben.id, name: 'Ben' }
    assert.deepEqual(await chosen(`for=${ben.id}&person=${ben.id}`), { person: named, for: named })
    // Cat has left too, but no entry names her
    assert.deepEqual(await chosen(`for=${cat.id}&person=${cat.id}`), nobody)

    const { owner: stranger } = await createOtherHousehold('Office')
    for (const id of [stranger.id, MISSING]) {
      assert.deepEqual(await chosen(`for=${id}&person=${id}`), nobody)
    }
  })

  test('pages offer no change of what is on their account', async ({ assert }) => {
    const home = await family()
    const visit = await login(home.ann)
    await leave(home.ben)

    const { props } = await inertiaPage(visit, '/transactions?month=all')
    const entries = props.entries as { id: number; canChange: boolean }[]
    const canChange = (id: number) => entries.find((entry) => entry.id === id)?.canChange
    assert.deepEqual(
      [home.paidByBen, home.toBen, home.forBen].map(({ id }) => canChange(id)),
      [false, false, true]
    )
    const { props: loan } = await inertiaPage(visit, `/loans/${home.loan.id}`)
    assert.deepEqual(loan.may, { change: false, money: false, delete: false, share: true })

    const refused = await answerTo(visit, ['DELETE', `/transactions/${home.toBen.id}`, {}])
    assert.include(refused.flash?.error, 'someone who has left the household')
    const alsoRefused = await answerTo(visit, ['DELETE', `/loans/${home.loan.id}`, {}])
    assert.include(alsoRefused.flash?.error, 'It can still be repaid')
  })
})

/** Another connection has to see the rows here, so they are deleted after it */
test.group('Someone leaves during a request', (group) => {
  group.each.timeout(30_000)
  group.each.setup(() => async () => {
    for (const table of ['scheduled_items', 'transactions', 'loans', 'accounts', 'households']) {
      await db.from(table).delete()
    }
    await db.from('users').delete()
  })

  test('is told in words when PostgreSQL refuses what they sent', async ({ assert }) => {
    const home = await family()
    const visit = await login(home.ben)
    await inertiaPage(visit, '/loans')
    const loans = await db.from('loans').count('* as total')

    const leaving = await db.transaction()
    try {
      await leave(home.asBen, { client: leaving })
      // It has no account to wait for, so only the trigger can refuse it
      const body = { ...money, person: 'New', direction: 'lent', predatesApp: true }
      const waiting = visit('/loans', body as never, 'POST', '/households/create')
      await waitForLocks(1)
      await leaving.commit()

      const response = await waiting
      assert.equal(response.status, 302)
      const { flash, props } = await inertiaPage(visit, '/households/create')
      assert.match(flash!.error, /^Someone has just left this household, so nothing was saved/)
      assert.property(props.errors, 'household')
      assert.deepEqual(await db.from('loans').count('* as total'), loans)
    } finally {
      if (!leaving.isCompleted) await leaving.rollback()
    }
  })
})
