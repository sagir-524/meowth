import type User from '#models/user'
import Transaction from '#models/transaction'
import ScheduledItem from '#models/scheduled_item'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { rm } from 'node:fs/promises'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { today } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { browser, inertiaPage, type Browser } from '#tests/helpers/browser'
import { createAccount, createCategory, createPerson } from '#tests/helpers/ledger'
import { createOtherHousehold, enter, memberFor } from '#tests/helpers/households'

/** "Household or personal" in the forms, the list and its filter */

type ForWhom = { id: number; name: string } | null
type Listed = { id: number; type: string; amount: number; personalFor: ForWhom }

const PERSON = 'Choose who it was for'
const NOT_HERE = 'This person is not in your household'

async function signIn(person: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return visit
}

/** Ann, signed in, and Ben in her household, and a stranger in another */
async function setup() {
  const ann = await createPerson({ fullName: 'Ann' })
  const ben = await createPerson({ fullName: 'Ben' })
  const { owner: stranger } = await createOtherHousehold()
  const bank = await createAccount({ userId: ann.id })
  const food = await createCategory({ name: 'Food' })
  const salary = await createCategory({ name: 'Salary', kind: 'income' })
  const visit = await signIn(ann)

  const fields = {
    type: 'expense',
    amount: '50',
    date: today(),
    note: '',
    fromAccountId: String(bank.id),
    categoryId: String(food.id),
  }
  const costFields = {
    name: 'Tuition',
    amount: '30',
    categoryId: String(food.id),
    accountId: String(bank.id),
    frequency: 'monthly',
    nextDueOn: today(),
    note: '',
  }

  return { ann, ben, stranger, bank, food, salary, visit, fields, costFields }
}

type Setup = Awaited<ReturnType<typeof setup>>
type Fields = Record<string, unknown>

/** As the form sends it with files: null becomes empty text */
function multipart(fields: Fields) {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.append(name, String(value ?? ''))
  body.append('attachments[0]', new File(['%PDF-1.4'], 'bill.pdf'))

  return body
}

function send(visit: Browser, method: string, path: string, fields: Fields, files: boolean) {
  const body = files ? multipart(fields) : (fields as Record<string, string>)
  return visit(path, body, method, '/transactions')
}

async function errorsOf(visit: Browser, path = '/transactions') {
  const { props } = await inertiaPage(visit, path)
  return props.errors
}

const entries = async () => {
  const rows = await Transaction.query().orderBy('id')
  return rows.map(({ personalForId }) => personalForId)
}

/** Values of "personalForId", what is saved, and the error if it is refused */
const VALUES: {
  title: string
  value?: (home: Setup) => unknown
  saved?: (home: Setup) => number | null
  error?: string
}[] = [
  { title: 'a member', value: ({ ben }) => ben.id, saved: ({ ben }) => ben.id },
  { title: 'the payer', value: ({ ann }) => String(ann.id), saved: ({ ann }) => ann.id },
  { title: 'null', value: () => null, saved: () => null },
  { title: 'empty text', value: () => '', saved: () => null },
  {
    title: 'someone from another household',
    value: ({ stranger }) => stranger.id,
    error: NOT_HERE,
  },
  { title: 'an unknown id', value: () => 999_999, error: NOT_HERE },
  { title: 'nobody', value: () => 0, error: PERSON },
  { title: 'a negative id', value: () => -1, error: PERSON },
  { title: 'a fraction', value: () => 1.5, error: PERSON },
  { title: 'junk', value: () => 'ben', error: PERSON },
]

const BODIES = [{ files: false }, { files: true }]

test.group('Personal costs, the forms', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => () => rm(attachmentsPath(), { recursive: true, force: true }))

  test('adds an expense for {title}, with files: {files}')
    .with(VALUES.flatMap((value) => BODIES.map((body) => ({ ...value, ...body }))))
    .run(async ({ assert }, { value, saved, error, files }) => {
      const home = await setup()
      const fields = { ...home.fields, personalForId: value!(home) }

      await send(home.visit, 'POST', '/transactions', fields, files)

      const errors = await errorsOf(home.visit)
      assert.equal(errors.personalForId, error)
      assert.deepEqual(await entries(), error ? [] : [saved!(home)])
    })

  test('changes whom an expense was for to {title}, with files: {files}')
    .with(
      [{ title: 'what it was, when left out' }, ...VALUES].flatMap((value) =>
        BODIES.map((body) => ({ ...(value as (typeof VALUES)[number]), ...body }))
      )
    )
    .run(async ({ assert }, { value, saved, error, files }) => {
      const home = await setup()
      const { ben, visit, fields } = home
      await send(visit, 'POST', '/transactions', { ...fields, personalForId: ben.id }, false)
      const { id } = await Transaction.firstOrFail()

      const changed = value ? { ...fields, personalForId: value(home) } : fields
      await send(visit, 'PUT', `/transactions/${id}`, { ...changed, amount: '60' }, files)

      const errors = await errorsOf(visit)
      assert.equal(errors.personalForId, error)
      const entry = await Transaction.findOrFail(id)
      assert.equal(entry.personalForId, saved ? saved(home) : ben.id)
      assert.equal(entry.amount, error ? 5000 : 6000)
    })

  test('adds a household cost when the field is left out', async ({ assert }) => {
    const { visit, fields } = await setup()

    await send(visit, 'POST', '/transactions', fields, false)

    assert.deepEqual(await entries(), [null])
  })

  test('drops the person when an expense becomes a transfer or income', async ({ assert }) => {
    const { visit, ann, ben, bank, salary, fields } = await setup()
    await send(visit, 'POST', '/transactions', { ...fields, personalForId: ben.id }, false)
    const { id } = await Transaction.firstOrFail()
    const wallet = await createAccount({ name: 'Wallet', userId: ann.id })

    await send(
      visit,
      'PUT',
      `/transactions/${id}`,
      { ...fields, type: 'income', toAccountId: bank.id, categoryId: salary.id },
      false
    )
    assert.deepEqual(await entries(), [null])

    const transfer = { ...fields, type: 'transfer', toAccountId: wallet.id, personalForId: ben.id }
    await send(visit, 'PUT', `/transactions/${id}`, transfer, false)
    assert.deepEqual(await entries(), [null])
    const { type } = await Transaction.firstOrFail()
    assert.equal(type, 'transfer')
  })

  test('adds and changes a scheduled cost for {title}')
    .with(VALUES)
    .run(async ({ assert }, { value, saved, error }) => {
      const home = await setup()
      const { visit, ben, costFields } = home
      const fields = { ...costFields, personalForId: value!(home) }
      const items = async () => {
        const rows = await ScheduledItem.query().orderBy('id')
        return rows.map(({ personalForId }) => personalForId)
      }

      await send(visit, 'POST', '/scheduled', fields, false)
      let errors = await errorsOf(visit, '/scheduled')
      assert.equal(errors.personalForId, error)
      assert.deepEqual(await items(), error ? [] : [saved!(home)])

      await ScheduledItem.query().delete()
      await send(visit, 'POST', '/scheduled', { ...costFields, personalForId: ben.id }, false)
      const { id } = await ScheduledItem.firstOrFail()
      await send(visit, 'PUT', `/scheduled/${id}`, fields, false)

      errors = await errorsOf(visit, '/scheduled')
      assert.equal(errors.personalForId, error)
      assert.deepEqual(await items(), [error ? ben.id : saved!(home)])
    })

  test('keeps whom a scheduled cost is for when left out, and pays it so', async ({ assert }) => {
    const { visit, ann, ben, bank, costFields } = await setup()
    await send(visit, 'POST', '/scheduled', { ...costFields, personalForId: ben.id }, false)
    const { id } = await ScheduledItem.firstOrFail()
    await send(visit, 'PUT', `/scheduled/${id}`, { ...costFields, name: 'School' }, false)

    const { props } = await inertiaPage(visit, '/scheduled')
    const forBen = { id: ben.id, name: 'Ben' }
    assert.deepEqual(
      (props.items as { personalFor: ForWhom }[]).map(({ personalFor }) => personalFor),
      [forBen]
    )
    assert.deepEqual((props.upcoming as { personalFor: ForWhom }[])[0].personalFor, forBen)
    const dashboard = await inertiaPage(visit, '/dashboard')
    assert.deepInclude((dashboard.props.coming as object[])[0], { personalFor: forBen })

    // Nothing of the person is sent when paying
    const payment = {
      dueOn: today(),
      amount: '30',
      date: today(),
      fromAccountId: String(bank.id),
    }
    await send(visit, 'POST', `/scheduled/${id}/pay`, payment, false)

    assert.deepEqual(await entries(), [ben.id])
    assert.notEqual(ben.id, ann.id)
  })

  test('offers the members of the open household, the person first', async ({ assert }) => {
    const { ann, ben } = await setup()
    const cem = await createPerson({ fullName: null, email: 'cem@example.com' })

    const { props } = await inertiaPage(await signIn(ben), '/dashboard')
    const { people } = props.entryForm as { people: ForWhom[] }

    assert.deepEqual(people, [
      { id: ben.id, name: 'Ben' },
      { id: ann.id, name: 'Ann' },
      { id: cem.id, name: 'cem@example.com' },
    ])
  })
})

test.group('Personal costs, the list', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  /** Expenses of 1 for the household, 2 for Ann and 4 for Ben, and an income of 8 */
  async function spent() {
    const home = await setup()
    const { ann, ben, bank, food, salary } = home
    const details = { date: today(), note: null }
    const expense = { ...details, type: 'expense' as const, fromAccountId: bank.id }
    for (const [amount, personalForId] of [
      [1, null],
      [2, ann.id],
      [4, ben.id],
    ] as const) {
      await createEntry({ ...expense, amount, categoryId: food.id, personalForId }, memberFor(ann))
    }
    await createEntry(
      { ...details, type: 'income', amount: 8, toAccountId: bank.id, categoryId: salary.id },
      memberFor(ann)
    )

    return home
  }

  async function list(visit: Browser, query: string) {
    const { props } = await inertiaPage(visit, `/transactions?${query}`)
    const rows = props.entries as Listed[]

    return {
      amounts: rows.map(({ amount }) => amount).sort((a, b) => a - b),
      totals: props.totals as { income: number; expense: number },
      total: (props.pagination as { total: number }).total,
      forWhom: (props.filters as { forWhom: unknown }).forWhom,
      rows,
    }
  }

  test('says whom each expense was for', async ({ assert }) => {
    const { visit, ann, ben } = await spent()

    const { rows } = await list(visit, '')

    assert.deepEqual(rows.map(({ amount, personalFor }) => [amount, personalFor]).sort(), [
      [1, null],
      [2, { id: ann.id, name: 'Ann', former: false }],
      [4, { id: ben.id, name: 'Ben', former: false }],
      [8, null],
    ])
  })

  test('filters by whom a cost was for', async ({ assert }) => {
    const { visit, ann, ben, stranger } = await spent()
    const shown = async (value: string) => {
      const { amounts, totals, total, forWhom } = await list(visit, `for=${value}`)
      assert.equal(total, amounts.length)
      return { amounts, income: totals.income, expense: totals.expense, forWhom }
    }
    const expenses = (amounts: number[], forWhom: unknown) => ({
      amounts,
      income: 0,
      expense: amounts.reduce((sum, amount) => sum + amount, 0),
      forWhom,
    })

    assert.deepEqual(await shown('household'), expenses([1], 'household'))
    assert.deepEqual(await shown('personal'), expenses([2, 4], 'personal'))
    assert.deepEqual(await shown(String(ann.id)), expenses([2], ann.id))
    assert.deepEqual(await shown(String(ben.id)), expenses([4], ben.id))
    // The same answer for someone of another household as for nobody
    assert.deepEqual(await shown(String(stranger.id)), expenses([], stranger.id))
    assert.deepEqual(await shown('999999'), expenses([], 999_999))
    for (const bad of ['', '0', '-1', '1.5', 'ben', '99999999999', 'Household']) {
      const { amounts, forWhom } = await list(visit, `for=${bad}`)
      assert.deepEqual([amounts, forWhom], [[1, 2, 4, 8], null], bad)
    }
  })

  test('filters together with the others', async ({ assert }) => {
    const { visit, ann, ben, bank, food } = await spent()
    const amounts = async (query: string) => {
      const found = await list(visit, query)
      return found.amounts
    }

    assert.deepEqual(await amounts('for=personal&type=income'), [])
    assert.deepEqual(await amounts('for=personal&type=expense'), [2, 4])
    assert.deepEqual(
      await amounts(`for=${ben.id}&category=${food.id}&account=${bank.id}&person=${ann.id}`),
      [4]
    )
    assert.deepEqual(await amounts(`for=${ben.id}&person=${ben.id}`), [])
    assert.deepEqual(await amounts('for=personal&q=nothing'), [])
    assert.deepEqual(await amounts('for=personal&month=2020-01'), [])
  })

  test('pages over what the filter finds, and stays after saving', async ({ assert }) => {
    const { visit, ann, ben, bank, food, fields } = await spent()
    for (let index = 0; index < 30; index++) {
      await createEntry(
        {
          type: 'expense',
          amount: 100,
          date: today(),
          note: null,
          fromAccountId: bank.id,
          categoryId: food.id,
          personalForId: ben.id,
        },
        memberFor(ann)
      )
    }

    const second = await list(visit, `for=${ben.id}&page=2`)
    assert.equal(second.total, 31)
    assert.equal(second.totals.expense, 3004)
    assert.lengthOf(second.rows, 1)

    const response = await visit(
      '/transactions',
      { ...fields, personalForId: '' },
      'POST',
      `/transactions?for=${ben.id}&page=2`
    )
    assert.include(response.headers.get('location'), `for=${ben.id}`)
  })

  test('shows nothing of other households with the filter', async ({ assert }) => {
    const { visit, ann, ben, bank } = await spent()
    const home = ann.currentHouseholdId!
    const { household, owner } = await createOtherHousehold()
    const there = await createCategory({ householdId: household.id })
    await enter(ann, household)
    await createEntry(
      {
        type: 'expense',
        amount: 16,
        date: today(),
        note: null,
        fromAccountId: bank.id,
        categoryId: there.id,
        personalForId: owner.id,
      },
      memberFor(ann)
    )
    await ann.merge({ currentHouseholdId: home }).save()
    const other = async (query: string) => {
      const { props } = await inertiaPage(visit, `/transactions?account=${bank.id}${query}`)
      return (props.otherEntries as unknown[]).length
    }

    assert.equal(await other(''), 1)
    for (const value of ['household', 'personal', String(ben.id)]) {
      assert.equal(await other(`&for=${value}`), 0, value)
    }
  })
})
