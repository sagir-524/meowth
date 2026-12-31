import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import { createEntry } from '#services/ledger/ledger_service'
import { upcoming } from '#services/planning/upcoming_service'
import { cardFields, createAccount, giveAccess } from '#tests/helpers/ledger'
import { addItem, household, type Home } from '#tests/helpers/scheduled'
import { firstMember, memberFor } from '#tests/helpers/households'

const createdAt = DateTime.fromISO('2026-01-01T00:00:00Z')

/** Statement on the 5th, due on the 20th */
const visa = (openingBalance: number, added = createdAt) =>
  createAccount({
    ...cardFields,
    name: 'Visa',
    openingBalance,
    statementDay: 5,
    dueDay: 20,
    createdAt: added,
  })

const buy = (home: Home, cardId: number, amount: number, date: string) =>
  createEntry(
    {
      type: 'expense',
      amount,
      date,
      note: null,
      fromAccountId: cardId,
      categoryId: home.housing.id,
    },
    memberFor(home.person)
  )

const at = async (date: string, days = 30) =>
  upcoming(await firstMember(), { days, now: new Date(`${date}T06:00:00Z`) })

test.group('Upcoming', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('has overdue and coming dates, and only the next of a cost can be paid', async ({
    assert,
  }) => {
    const home = await household()
    await addItem(home, { name: 'Milk', frequency: 'weekly', nextDueOn: '2026-03-08' })
    await addItem(home, { name: 'Far', frequency: 'once', nextDueOn: '2026-04-15' })

    const rows = await at('2026-03-15', 7)

    assert.deepEqual(
      rows.map((row) => [row.name, row.dueOn, row.kind === 'cost' && row.payable]),
      [
        ['Milk', '2026-03-08', true],
        ['Milk', '2026-03-15', false],
        ['Milk', '2026-03-22', false],
      ]
    )
  })

  test('shows a card once, with what of it is overdue', async ({ assert }) => {
    const home = await household()
    const card = await visa(-10_000)
    await buy(home, card.id, 3_000, '2026-03-01')

    // 20 February was missed, and the bill due 20 March includes it
    const [row, ...others] = await at('2026-03-10')

    assert.lengthOf(others, 0)
    assert.deepInclude(row, {
      kind: 'card',
      amount: 13_000,
      dueOn: '2026-03-20',
      overdueSince: '2026-02-20',
      overdueAmount: 10_000,
      final: true,
    })
  })

  test('says that a bill can still grow before its statement', async ({ assert }) => {
    await visa(-10_000, DateTime.fromISO('2026-03-01T00:00:00Z'))

    const [row] = await at('2026-03-02')

    assert.deepInclude(row, { dueOn: '2026-03-20', overdueSince: null, final: false })
  })

  test('has no bill from before the card was added, nor a paid one', async ({ assert }) => {
    const bank = await createAccount({ openingBalance: 100_000 })
    const home = await household()
    const card = await visa(-10_000, DateTime.fromISO('2026-03-25T00:00:00Z'))
    await giveAccess(bank, home.person, { spend: true })

    assert.deepEqual(await at('2026-03-25', 7), [])

    await createEntry(
      {
        type: 'transfer',
        amount: 10_000,
        date: '2026-03-26',
        note: null,
        fromAccountId: bank.id,
        toAccountId: card.id,
      },
      memberFor(home.person)
    )
    assert.deepEqual(await at('2026-03-26'), [])
  })
})
