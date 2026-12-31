import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import { setSavingsTarget } from '#services/planning/budget_service'
import { createEntry } from '#services/ledger/ledger_service'
import { safeToSpend } from '#services/planning/safe_to_spend_service'
import { markPaid } from '#services/planning/scheduled_item_service'
import { cardFields, createAccount, giveAccess } from '#tests/helpers/ledger'
import { addItem, household, NOW, payment, type Home } from '#tests/helpers/scheduled'
import { memberFor, defaultHousehold } from '#tests/helpers/households'

/**
 * The first person, who owns the accounts that "createAccount" makes. Set before
 * each test.
 */
let me: { id: number }

async function inOurHousehold() {
  const { ownerId } = await defaultHousehold()
  me = { id: ownerId }
}

/** NOW is 15 March 2026 */
async function figures(now = NOW) {
  return safeToSpend(me, { now })
}

/** The bank has 100,000 paisa. A card owes 7,000, a wallet holds 5,000. */
async function withCard({ person }: Home, openingBalance = -7_000) {
  await createAccount({ type: 'wallet', openingBalance: 5_000 })
  const card = await createAccount({ ...cardFields, name: 'Visa', openingBalance })
  await giveAccess(card, person, { spend: true })

  return card
}

test.group('Safe to spend', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)

  test('takes scheduled costs, card debt and the savings target off the money', async ({
    assert,
  }) => {
    const home = await household()
    await withCard(home)
    await setSavingsTarget(me, 10_000, { now: NOW })
    await addItem(home, { amount: 15_000, nextDueOn: '2026-03-31' })

    assert.deepEqual(await figures(), {
      money: 105_000,
      scheduled: 15_000,
      cardsOwed: 7_000,
      savings: 10_000,
      // 105,000 - 15,000 - 7,000 - 10,000
      result: 73_000,
    })
  })

  test('counts every unpaid date to the end of the month, overdue ones too', async ({ assert }) => {
    const home = await household()
    // 6, 13, 20 and 27 March, and 27 February which is overdue
    await addItem(home, { name: 'Milk', amount: 100, frequency: 'weekly', nextDueOn: '2026-02-27' })
    // Overdue one-off
    await addItem(home, { name: 'Fee', amount: 1_000, frequency: 'once', nextDueOn: '2026-01-05' })
    // The last day of this month counts, the first of the next does not
    await addItem(home, { name: 'End', amount: 20_000, frequency: 'once', nextDueOn: '2026-03-31' })
    await addItem(home, { name: 'April', amount: 7, frequency: 'once', nextDueOn: '2026-04-01' })

    const { scheduled, result } = await figures()

    assert.equal(scheduled, 5 * 100 + 1_000 + 20_000)
    assert.equal(result, 100_000 - 21_500)
  })

  test('leaves out what is paid', async ({ assert }) => {
    const home = await household()
    const once = await addItem(home, { frequency: 'once', nextDueOn: '2026-03-10' })
    await markPaid(
      once.id,
      payment(home, '2026-03-10', { date: '2026-03-10' }),
      memberFor(home.person)
    )

    const { money, scheduled, result } = await figures()

    assert.deepEqual([money, scheduled, result], [85_000, 0, 85_000])
  })

  test('stays the same when a cost is paid at its amount from the {from}')
    .with([{ from: 'bank' }, { from: 'card' }] as const)
    .run(async ({ assert }, { from }) => {
      const home = await household()
      const card = await withCard(home)
      const rent = await addItem(home, { nextDueOn: '2026-03-10' })
      const before = await figures()

      const fromAccountId = from === 'bank' ? home.bank.id : card.id
      await markPaid(
        rent.id,
        payment(home, '2026-03-10', { date: '2026-03-10', fromAccountId }),
        memberFor(home.person)
      )
      const after = await figures()

      assert.equal(after.result, before.result)
      assert.equal(after.scheduled, 0)
    })

  test('does not count a card bill again, and leaves out archived accounts', async ({ assert }) => {
    const home = await household()
    const card = await withCard(home)
    await createAccount({ openingBalance: 999, archivedAt: DateTime.now() })
    await createAccount({
      ...cardFields,
      openingBalance: -999,
      archivedAt: DateTime.now(),
    })
    // Billed on 1 March, and bought after the statement
    await createEntry(
      {
        type: 'expense',
        amount: 3_000,
        date: '2026-03-10',
        note: null,
        fromAccountId: card.id,
        categoryId: home.housing.id,
      },
      memberFor(home.person)
    )

    const { money, cardsOwed, result } = await figures()

    assert.deepEqual([money, cardsOwed, result], [105_000, 10_000, 95_000])
  })

  test('is not raised by an overpaid card, and has no savings without a target', async ({
    assert,
  }) => {
    await withCard(await household(), 4_000)

    const { cardsOwed, savings, result } = await figures()

    assert.deepEqual([cardsOwed, savings, result], [0, 0, 105_000])
  })

  test('can be negative', async ({ assert }) => {
    await household()
    await setSavingsTarget(me, 200_000, { now: NOW })

    const { result } = await figures()

    assert.equal(result, -100_000)
  })

  test('takes the month from Bangladesh time', async ({ assert }) => {
    const home = await household()
    await addItem(home, { frequency: 'once', nextDueOn: '2026-04-01' })

    // 31 March 18:30 UTC is 1 April in Dhaka
    const { scheduled } = await figures(new Date('2026-03-31T18:30:00Z'))

    assert.equal(scheduled, 15_000)
  })
})
