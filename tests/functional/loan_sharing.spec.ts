import Attachment from '#models/attachment'
import Loan from '#models/loan'
import LoanShare from '#models/loan_share'
import Notification from '#models/notification'
import type User from '#models/user'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { readdir, rm } from 'node:fs/promises'
import { alertChannel } from '#shared/alert_text'
import { MAX_HOUSEHOLD_STORAGE, attachmentMessages } from '#shared/attachment_rules'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { findBalance } from '#services/accounts/balance_service'
import { today } from '#utils/dates'
import { addRepayment, createLoan, type NewLoanInput } from '#services/loans/loan_service'
import { pushesSettled } from '#services/alerts/push_delivery_service'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createPerson, leave, memberFor } from '#tests/helpers/households'
import { queriesOf } from '#tests/helpers/queries'
import { createAccount, giveAccess } from '#tests/helpers/ledger'
import { listen } from '#tests/helpers/live'
import { fakePushService } from '#tests/helpers/push'

/** Sharing a loan over HTTP. The rules themselves are in "tests/unit/loan_sharing.spec.ts". */

const TODAY = today()
const PDF = '%PDF-1.4\n%%EOF\n'

type Share = { userId: number; shared: boolean; manage: boolean }
type LoanProps = { id: number; createdBy: string; createdByFormer: boolean; own: boolean }

const shared = ({ id }: User): Share => ({ userId: id, shared: true, manage: false })
const managing = ({ id }: User): Share => ({ userId: id, shared: true, manage: true })
const none = ({ id }: User): Share => ({ userId: id, shared: false, manage: false })

async function login({ email }: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email, password: 'password' })
  return visit
}

/** Ann lent money from her bank. Nobody has a right on an account of somebody else. */
async function setup() {
  const ann = await createPerson({ fullName: 'Ann' })
  const ben = await createPerson({ fullName: 'Ben' })
  const cat = await createPerson({ fullName: 'Cat' })
  const bank = await createAccount({ userId: ann.id, name: 'Bank', openingBalance: 100_000 })
  const purse = await createAccount({ userId: ben.id, name: 'Purse', openingBalance: 50_000 })
  const make = (fields: Partial<NewLoanInput> = {}) =>
    createLoan(
      {
        ...{ person: 'Rahim', direction: 'lent', amount: 30_000, date: TODAY, dueOn: null },
        ...{ note: null, accountId: bank.id, predatesApp: false, ...fields },
      },
      memberFor(ann)
    )
  const { loan } = await make()
  const visits = { ann: await login(ann), ben: await login(ben), cat: await login(cat) }

  /** What the form of the loan's page sends */
  const share = (visit: Browser, people: Share[], everyone = false, id = loan.id) =>
    visit(`/loans/${id}/sharing`, { everyone, people } as never, 'PUT', `/loans/${id}`)
  /** Whether they can open it: 200 or 404 */
  const show = async (visit: Browser, id = loan.id) => {
    const { status } = await visit(`/loans/${id}`)
    return status
  }
  const list = async (visit: Browser) => {
    const { props } = await inertiaPage(visit, '/loans')
    return props.loans as LoanProps[]
  }
  const fields = (changes: Record<string, string> = {}) => ({
    ...{ person: 'Rahim', direction: 'lent', amount: '300', date: TODAY, dueOn: '', note: '' },
    ...{ accountId: String(bank.id), ...changes },
  })
  const repayment = (amount: string, account = purse) => ({
    ...{ amount, date: TODAY, note: '', accountId: String(account.id) },
  })

  return {
    ...{ ann, ben, cat, bank, purse, loan, visits, make, share, show, list, fields, repayment },
  }
}

function withFile(fields: Record<string, string>) {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.append(name, value)
  body.append('attachments[0]', new File([PDF], 'slip.pdf'))
  return body
}

/** The page after a redirect, with its errors and toasts */
const after = async (visit: Browser, response: Response) => {
  const location = new URL(response.headers.get('location')!, 'http://localhost').pathname
  return { location, ...(await inertiaPage(visit, location)) }
}

const stored = () => readdir(attachmentsPath()).catch(() => [] as string[])

test.group('Sharing a loan', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => () => rm(attachmentsPath(), { recursive: true, force: true }))

  /**
   * Of the whole page, with the session, the shared props and everything on it. Each is a
   * trip to the database. Before raising one, see if another can go.
   */
  const MOST_QUERIES = [
    { who: 'whoever added it', most: 12 },
    { who: 'someone who can manage it', most: 12 },
    { who: 'someone who can only see it', most: 11 },
    { who: 'the owner of its account', most: 12 },
  ]

  test('the page needs no more queries for a longer loan, for {who}')
    .with(MOST_QUERIES)
    .run(async ({ assert }, { who, most }) => {
      const { visits, ann, ben, cat, bank, purse, loan, make, share } = await setup()
      const isOwner = who === 'the owner of its account'
      if (isOwner) await giveAccess(purse, ann, { spend: true })
      const made = isOwner ? await make({ accountId: purse.id }) : { loan }
      const { id } = made.loan
      const asBen = who === 'someone who can manage it' ? managing(ben) : shared(ben)
      await share(visits.ann, [asBen, managing(cat)], false, id)
      const visit = who === 'whoever added it' ? visits.ann : visits.ben

      const grow = async (person: User, accountId: number) => {
        const details = { amount: 100, date: TODAY, note: null, accountId }
        await addRepayment(id, details, memberFor(person))
      }
      const count = async () => {
        let entries: unknown[] = []
        const queries = await queriesOf(async () => {
          const { props } = await inertiaPage(visit, `/loans/${id}`)
          entries = props.entries as unknown[]
        })
        return { queries, entries }
      }

      await grow(ann, bank.id)
      const short = await count()
      const jar = await createAccount({ userId: cat.id, name: 'Jar', openingBalance: 900 })
      await giveAccess(jar, ann, { spend: true })
      await grow(ann, jar.id)
      await grow(ben, purse.id)
      const long = await count()

      assert.isAbove(long.entries.length, short.entries.length)
      assert.equal(long.queries.length, short.queries.length)
      assert.isAtMost(long.queries.length, most, long.queries.join('\n@@'))
    })

  test('with a member, who then sees it, and only it', async ({ assert }) => {
    const { visits, ben, cat, loan, make, share, show, list } = await setup()
    await make({ person: 'Karim' })
    assert.equal(await show(visits.ben), 404)

    const saved = await after(visits.ann, await share(visits.ann, [shared(ben), none(cat)]))

    assert.equal(saved.location, `/loans/${loan.id}`)
    assert.equal(saved.flash?.success, 'Saved who can see the loan')
    assert.deepEqual(saved.props.errors, {})
    assert.equal(await show(visits.ben), 200)
    assert.equal(await show(visits.cat), 404)
    const [one, ...rest] = await list(visits.ben)
    assert.lengthOf(rest, 0)
    assert.include(one, { id: loan.id, createdBy: 'Ann', createdByFormer: false, own: false })
    const ofAnn = await list(visits.ann)
    assert.isTrue(ofAnn.every(({ own }) => own))

    await share(visits.ann, [none(ben)])
    assert.equal(await show(visits.ben), 404)
    assert.deepEqual(await list(visits.ben), [])
  })

  test('with everyone, also with someone who joins later', async ({ assert }) => {
    const { visits, ben, make, share, show } = await setup()
    const { loan: byName } = await make({ person: 'Karim' })
    await share(visits.ann, [], true)
    await share(visits.ann, [shared(ben)], false, byName.id)
    for (const visit of [visits.ben, visits.cat]) assert.equal(await show(visit), 200)

    const dan = await login(await createPerson({ fullName: 'Dan' }))

    assert.equal(await show(dan), 200)
    assert.equal(await show(dan, byName.id), 404)
    const { props } = await inertiaPage(dan, '/notifications')
    assert.equal(props.unreadNotifications, 0)
  })

  test('sends the form what is saved, and whom to choose from', async ({ assert }) => {
    const { visits, ann, ben, cat, loan, share } = await setup()
    const props = async (visit: Browser) => {
      const { props: all } = await inertiaPage(visit, `/loans/${loan.id}`)
      const members = all.members as { id: number }[] | null
      return { ...all, sharing: all.sharing, members: members && members.map(({ id }) => id) }
    }

    const all = { change: true, money: true, delete: true, share: true }
    assert.containsSubset(await props(visits.ann), {
      ...{ sharing: { everyone: false, people: [] }, members: [ben.id, cat.id], may: all },
      loan: { own: true, createdBy: 'Ann' },
    })

    await share(visits.ann, [managing(ben), shared(cat)])
    const sharing = {
      everyone: false,
      people: [
        { userId: ben.id, manage: true },
        { userId: cat.id, manage: false },
      ],
    }
    // Whoever added it is not among them, and a manager finds themselves
    assert.containsSubset(await props(visits.ben), {
      ...{ sharing, members: [ben.id, cat.id], loan: { own: false } },
      may: { change: true, money: false, delete: false, share: true },
    })
    const forCat = await props(visits.cat)
    assert.isNull(forCat.sharing)
    assert.isNull(forCat.members)

    // With everyone, only those who manage it are named
    await share(visits.ann, [managing(ben), shared(cat)], true)
    const forAnn = await props(visits.ann)
    assert.deepEqual(forAnn.sharing, {
      everyone: true,
      people: [{ userId: ben.id, manage: true }],
    })
    assert.notInclude(forAnn.members!, ann.id)
  })

  test('names whoever added it, also once they have left', async ({ assert }) => {
    const { visits, ann, ben, loan, share, list } = await setup()
    // From before the app and by someone who does not own the household
    const { loan: old } = await createLoan(
      {
        ...{ person: 'Salma', direction: 'lent', amount: 500, date: TODAY, dueOn: null },
        ...{ note: null, accountId: null, predatesApp: true },
      },
      memberFor(ben)
    )
    await share(visits.ben, [managing(ann)], false, old.id)
    await leave(ben)

    const loans = await list(visits.ann)
    const named = loans.find(({ id }) => id === old.id)
    assert.include(named, { createdBy: 'Ben', createdByFormer: true, own: false })
    const { props } = await inertiaPage(visits.ann, `/loans/${old.id}`)
    assert.include(props.loan as LoanProps, { createdBy: 'Ben', createdByFormer: true })
    assert.notInclude(
      (props.members as { id: number }[]).map(({ id }) => id),
      ben.id
    )
    assert.equal(loan.createdBy, ann.id)
  })

  test('lets them repay from their own account, with a file, and tells whoever added it', async ({
    assert,
  }) => {
    const { visits, ben, cat, loan, purse, bank, share, repayment } = await setup()
    await share(visits.ann, [shared(ben), shared(cat)])
    const from = `/loans/${loan.id}`

    const response = await visits.ben(
      `${from}/repayments`,
      withFile(repayment('100')),
      'POST',
      from
    )

    const saved = await after(visits.ben, response)
    assert.equal(saved.flash?.success, 'Added repayment of ৳100.00')
    assert.equal((await findBalance(purse.id))!.balance, 60_000)
    assert.equal((await findBalance(bank.id))!.balance, 70_000)
    // Both the other two, and not he
    const alert = await Notification.findByOrFail('kind', 'loan_repaid')
    assert.deepEqual([alert.loanId, alert.amount, alert.outstanding], [loan.id, 10_000, 20_000])
    const unread = async (visit: Browser) => {
      const { props } = await inertiaPage(visit, '/notifications')
      return props.unreadNotifications
    }
    assert.deepEqual(
      [await unread(visits.ann), await unread(visits.ben), await unread(visits.cat)],
      [1, 1, 2]
    )
    const opened = await visits.ann(`/notifications/${alert.id}/open`, {}, 'POST')
    assert.equal(opened.headers.get('location'), from)
    // She opens his file, without any right on his account
    const { id: file } = await Attachment.firstOrFail()
    const slip = await visits.ann(`/attachments/${file}`)
    assert.equal(await slip.text(), PDF)
  })

  test('tells nobody of a repayment that is not saved', async ({ assert }) => {
    const { visits, ann, ben, loan, purse, share, repayment } = await setup()
    await share(visits.ann, [shared(ben)])
    // An entry of the household whose file takes all the room there is
    const { opening } = await createLoan(
      {
        ...{ person: 'Karim', direction: 'lent', amount: 100, date: TODAY, dueOn: null },
        ...{ note: null, accountId: purse.id, predatesApp: false },
      },
      memberFor(ben)
    )
    await Attachment.create({
      ...{ transactionId: opening!.id, originalName: 'big.pdf', mimeType: 'application/pdf' },
      ...{ size: MAX_HOUSEHOLD_STORAGE, storagePath: 'big', uploadedBy: ben.id },
    })
    const stream = await listen(visits.ann, 'ann', alertChannel(ann.id))
    const from = `/loans/${loan.id}`

    const full = await visits.ben(`${from}/repayments`, withFile(repayment('100')), 'POST', from)
    const tooMuch = await visits.ben(`${from}/repayments`, repayment('301'), 'POST', from)

    const { props } = await after(visits.ben, tooMuch)
    assert.match(props.errors.amount, /still owed/)
    assert.equal(full.headers.get('location'), tooMuch.headers.get('location'))
    await stream.close()
    assert.deepEqual(stream.messages, [])
    assert.lengthOf(await Notification.query().where('kind', 'loan_repaid'), 0)
    assert.equal((await findBalance(purse.id))!.balance, 49_900)
    assert.isEmpty(await stored())

    // It was the file, and nothing else
    await visits.ben(`${from}/repayments`, withFile(repayment('100')), 'POST', from)
    const again = await inertiaPage(visits.ben, from)
    assert.equal(again.props.errors.attachments, attachmentMessages.householdFull)
  })

  test('sends live messages and pushes to the right people only', async ({ assert, cleanup }) => {
    const push = await fakePushService(cleanup)
    const { visits, ann, ben, cat, loan, share, repayment } = await setup()
    const people = { ann, ben, cat }
    const names = ['ann', 'ben', 'cat'] as const
    const devices = { ann: push.device(), ben: push.device(), cat: push.device() }
    const streams = []
    for (const name of names) {
      await devices[name].saveFor(people[name])
      streams.push(await listen(visits[name], name, alertChannel(people[name].id)))
    }

    await share(visits.ann, [shared(ben)])
    // Saying the same again is no news
    await share(visits.ann, [managing(ben)])
    await visits.ben(`/loans/${loan.id}/repayments`, repayment('100'), 'POST', `/loans/${loan.id}`)
    await pushesSettled()
    for (const stream of streams) await stream.close()

    const kinds = streams.map(({ messages }) =>
      messages.flatMap(({ payload }) => payload.alerts.map((one: { kind: string }) => one.kind))
    )
    assert.deepEqual(kinds, [['loan_repaid'], ['loan_shared'], []])
    assert.deepEqual(
      names.map((name) => devices[name].messages().length),
      [1, 1, 0]
    )
    const [told] = streams[0].messages
    assert.containsSubset(told.payload.alerts[0], {
      ...{ loanId: loan.id, person: 'Rahim', creatorName: 'Ben' },
      ...{ amount: 10_000, outstanding: 20_000 },
    })
  })

  test('with Manage but without "Add expenses", lets them change the details only', async ({
    assert,
  }) => {
    const { visits, ben, bank, loan, share, fields } = await setup()
    await share(visits.ann, [managing(ben)])
    const url = `/loans/${loan.id}`
    const change = async (body: Record<string, string> | FormData) =>
      after(visits.ben, await visits.ben(url, body, 'PUT', url))

    const details = await change(fields({ person: 'Rahim Uddin', dueOn: TODAY, note: 'Roof' }))
    assert.equal(details.flash?.success, 'Saved the loan')
    await loan.refresh()
    assert.include(loan, { person: 'Rahim Uddin', dueOn: TODAY, note: 'Roof', amount: 30_000 })

    const kept = { person: 'Rahim Uddin' }
    const amount = await change(fields({ ...kept, amount: '299' }))
    assert.deepEqual(Object.keys(amount.props.errors), ['loan'])
    const file = await change(withFile(fields(kept)))
    assert.deepEqual(Object.keys(file.props.errors), ['attachments'])
    const deleted = await after(visits.ben, await visits.ben(url, {}, 'DELETE', url))
    assert.equal(deleted.location, url)
    assert.isString(deleted.flash?.error)

    await loan.refresh()
    assert.include(loan, { amount: 30_000, note: 'Roof' })
    assert.lengthOf(await Attachment.all(), 0)
    assert.isEmpty(await stored())

    // It was only that right
    await giveAccess(bank, ben, { spend: true })
    const allowed = await change(fields({ ...kept, amount: '299' }))
    assert.equal(allowed.flash?.success, 'Saved the loan')
    await visits.ben(url, {}, 'DELETE', url)
    assert.isNull(await Loan.find(loan.id))
  })

  test('does not let a manager add, limit or remove whoever added it', async ({ assert }) => {
    const { visits, ann, ben, cat, loan, share, show } = await setup()
    await share(visits.ann, [managing(ben)])
    const refusal = 'Ann can always see and manage the loan they added'

    for (const one of [managing(ann), shared(ann), none(ann)]) {
      const response = await share(visits.ben, [managing(ben), managing(cat), one])
      const { props, flash } = await after(visits.ben, response)
      assert.deepEqual(props.errors, { people: refusal })
      assert.isUndefined(flash?.success)
    }
    assert.equal(await show(visits.cat), 404)

    // Leaving her out does nothing to her either
    await share(visits.ben, [managing(ben), managing(cat)])
    const { props } = await inertiaPage(visits.ann, `/loans/${loan.id}`)
    assert.deepEqual(props.may, { change: true, money: true, delete: true, share: true })
    assert.lengthOf(await LoanShare.query().where('userId', ann.id), 0)
  })

  test('sends a manager who gives it up to the list', async ({ assert }) => {
    const { visits, ben, cat, loan, share, show } = await setup()
    await share(visits.ann, [managing(ben), shared(cat)])

    const { location, flash, props } = await after(
      visits.ben,
      await share(visits.ben, [none(ben), shared(cat)])
    )

    assert.equal(location, '/loans')
    assert.equal(flash?.success, 'Saved who can see the loan')
    assert.deepEqual(props.loans, [])
    assert.equal(await show(visits.ben), 404)
    assert.equal(await show(visits.cat), 200)

    // Only the right to manage it, and they stay on its page
    await share(visits.ann, [managing(ben)])
    const stays = await after(visits.ben, await share(visits.ben, [shared(ben)]))
    assert.equal(stays.location, `/loans/${loan.id}`)
    assert.isNull(stays.props.sharing)
  })

  test('refuses whoever only sees it, and does not find it for others', async ({ assert }) => {
    const { visits, ben, loan, share } = await setup()
    await share(visits.ann, [shared(ben)])

    const refused = await after(visits.ben, await share(visits.ben, [managing(ben)]))
    assert.deepEqual(refused.props.errors, {
      loan: 'You cannot change this loan. Whoever added it can let you manage it',
    })
    const missing = await share(visits.cat, [])
    assert.equal(missing.status, 404)
    const [row, ...rest] = await LoanShare.query().where('loanId', loan.id)
    assert.lengthOf(rest, 0)
    assert.deepEqual([row.userId, row.canManage], [ben.id, false])

    const guest = browser()
    await guest('/login')
    const signedOut = await share(guest, [managing(ben)])
    assert.equal(signedOut.headers.get('location'), '/login')
  })

  test('shows mistakes next to their fields', async ({ assert }) => {
    const { visits, ann, ben, loan } = await setup()
    const stranger = await createPerson({ household: null })
    const url = `/loans/${loan.id}`
    const errors = async (body: Record<string, unknown>) => {
      const response = await visits.ann(`${url}/sharing`, body as never, 'PUT', url)
      const { props } = await after(visits.ann, response)
      return Object.keys(props.errors)
    }
    const people = [shared(ben)]

    assert.deepEqual(await errors({ people }), ['everyone'])
    assert.deepEqual(await errors({ everyone: 'x', people }), ['everyone'])
    assert.deepEqual(await errors({ everyone: true }), ['people'])
    assert.deepEqual(await errors({ everyone: true, people: 'x' }), ['people'])
    assert.deepEqual(await errors({ everyone: false, people: [...people, ...people] }), ['people'])
    assert.deepEqual(await errors({ everyone: false, people: [shared(stranger)] }), ['people'])
    assert.deepEqual(await errors({ everyone: false, people: [shared(ann)] }), ['people'])
    assert.deepEqual(
      await errors({ everyone: false, people: [{ ...shared(ben), userId: 2_147_483_648 }] }),
      ['people']
    )
    assert.deepEqual(await errors({ everyone: false, people: [{ userId: ben.id }] }), [
      'people.0.shared',
      'people.0.manage',
    ])
    const many = Array.from({ length: 501 }, (_, index) => ({ ...shared(ben), userId: index + 1 }))
    assert.deepEqual(await errors({ everyone: false, people: many }), ['people'])
    assert.lengthOf(await LoanShare.all(), 0)
  })
})
