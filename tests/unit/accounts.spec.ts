import Account from '#models/account'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { countCash, createEntry } from '#services/ledger'
import { findBalance } from '#services/balances'
import { today } from '#services/dates'
import {
  AccountError,
  accountOverview,
  archiveAccount,
  createAccount,
  deleteAccount,
  restoreAccount,
  updateAccount,
} from '#services/accounts'
import { createAccount as account, createCategory, createPerson } from '#tests/helpers/ledger'

async function assertRefused(
  assert: Assert,
  field: AccountError['field'],
  message: RegExp,
  write: () => Promise<unknown>
) {
  try {
    await write()
  } catch (error) {
    if (!(error instanceof AccountError)) throw error
    assert.equal(error.field, field)
    assert.match(error.message, message)
    return
  }
  assert.fail('Expected an AccountError')
}

async function spend(accountId: number, amount: number) {
  const [person, category] = [await createPerson(), await createCategory()]

  return createEntry(
    {
      type: 'expense',
      amount,
      date: today(),
      note: null,
      fromAccountId: accountId,
      categoryId: category.id,
    },
    person
  )
}

const card = { creditLimit: 5_000_000, statementDay: 5, dueDay: 25 }

test.group('Account service', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('keeps only the fields of the type', async ({ assert }) => {
    const person = await createPerson()

    const bank = await createAccount('bank', {
      name: '  City  ',
      openingBalance: -100,
      userId: person.id,
      ...card,
    })

    assert.equal(bank.name, 'City')
    assert.equal(bank.openingBalance, -100)
    assert.isNotOk(bank.userId)
    assert.isNotOk(bank.creditLimit)
  })

  test('stores the amount owed on a card as a negative balance', async ({ assert }) => {
    const owing = await createAccount('card', { name: 'A', amountOwed: 12_345, ...card })
    const clear = await createAccount('card', { name: 'B', amountOwed: 0, ...card })

    assert.strictEqual(owing.openingBalance, -12_345)
    assert.strictEqual(clear.openingBalance, 0)
  })

  test('keeps an overpaid opening balance unless an amount is given', async ({ assert }) => {
    const visa = await account({ type: 'card', openingBalance: 700, ...card })

    await updateAccount(visa.id, { name: 'Renamed', ...card })
    await visa.refresh()
    assert.equal(visa.openingBalance, 700)

    await updateAccount(visa.id, { name: 'Renamed', amountOwed: 300, ...card })
    await visa.refresh()
    assert.equal(visa.openingBalance, -300)

    // With nothing in the card's favour, leaving the amount out is a mistake
    await assertRefused(assert, 'amountOwed', /Enter the amount/, () =>
      updateAccount(visa.id, { name: 'Renamed', ...card })
    )
  })

  test('refuses a name or a cash owner that is taken', async ({ assert }) => {
    const person = await createPerson()
    await createAccount('cash', { name: 'Purse', openingBalance: 0, userId: person.id })

    await assertRefused(assert, 'name', /already has this name/, () =>
      createAccount('bank', { name: 'PURSE', openingBalance: 0 })
    )
    await assertRefused(assert, 'userId', /already has a cash account/, () =>
      createAccount('cash', { name: 'Other', openingBalance: 0, userId: person.id })
    )
    await assertRefused(assert, 'userId', /does not exist/, () =>
      createAccount('cash', { name: 'Other', openingBalance: 0, userId: 999_999 })
    )
  })

  test('archives only an empty account', async ({ assert }) => {
    const bank = await account({ openingBalance: 500 })

    await assertRefused(assert, 'account', /remaining balance first/, () => archiveAccount(bank.id))

    await spend(bank.id, 500)
    const archived = await archiveAccount(bank.id)
    assert.isNotNull(archived.archivedAt)

    await assertRefused(assert, 'account', /Restore this account/, () =>
      updateAccount(bank.id, { name: 'X', openingBalance: 9 })
    )
    const restored = await restoreAccount(bank.id)
    assert.isNull(restored.archivedAt)
  })

  test('refuses to restore when the name or the cash slot is taken', async ({ assert }) => {
    const person = await createPerson()
    const bank = await account({ name: 'City' })
    const cash = await account({ type: 'cash', userId: person.id })
    await archiveAccount(bank.id)
    await archiveAccount(cash.id)
    await account({ name: 'city' })
    await account({ type: 'cash', userId: person.id })

    await assertRefused(assert, 'account', /"City" cannot be restored.*name/, () =>
      restoreAccount(bank.id)
    )
    await assertRefused(assert, 'account', /another cash account/, () => restoreAccount(cash.id))
  })

  test('deletes only an account without entries', async ({ assert }) => {
    const unused = await account({ openingBalance: 100 })
    const used = await account()
    await spend(used.id, 100)

    await deleteAccount(unused.id)
    assert.isNull(await Account.find(unused.id))
    await assertRefused(assert, 'account', /only be archived/, () => deleteAccount(used.id))
  })

  test('throws "row not found" for an id that does not exist', async ({ assert }) => {
    for (const id of [0, 999_999, 99_999_999_999]) {
      await assert.rejects(() => archiveAccount(id), 'Row not found')
    }
  })

  test('totals money and card debt apart, without archived accounts', async ({ assert }) => {
    const { totals: before } = await accountOverview()
    const bank = await account({ openingBalance: 10_000 })
    await account({ type: 'wallet', openingBalance: -1_000 })
    await account({ type: 'card', openingBalance: -4_000, ...card })
    await account({ type: 'card', openingBalance: 900, ...card })
    const gone = await account()
    await archiveAccount(gone.id)
    await spend(bank.id, 2_000)

    const { totals, accounts } = await accountOverview()

    assert.equal(totals.money - before.money, 7_000)
    assert.equal(totals.cardsOwed - before.cardsOwed, 4_000)
    assert.isTrue(accounts.find((item) => item.account.id === bank.id)!.hasEntries)
    assert.isFalse(accounts.find((item) => item.account.id === gone.id)!.hasEntries)
  })

  test('counting cash makes the balance match', async ({ assert }) => {
    const person = await createPerson()
    const cash = await account({ type: 'cash', openingBalance: 500 })

    await countCash({ accountId: cash.id, countedAmount: 200 }, person)

    const { balance } = (await findBalance(cash.id))!
    assert.equal(balance, 200)
  })
})

/* Real transactions, because a lock cannot be seen from inside one */
test.group('Account service locking', (group) => {
  group.each.setup(() => async () => {
    await db.from('transactions').delete()
    await db.from('accounts').delete()
    await db.from('categories').whereNull('system_key').delete()
    await db.from('users').delete()
  })

  test('archiving waits for an entry being saved, and then sees it', async ({ assert }) => {
    const [person, category, bank] = [await createPerson(), await createCategory(), await account()]
    const saving = await db.transaction()
    await createEntry(
      {
        type: 'expense',
        amount: 100,
        date: today(),
        note: null,
        fromAccountId: bank.id,
        categoryId: category.id,
      },
      person,
      { client: saving }
    )

    let settled = false
    const archiving = archiveAccount(bank.id)
      .then(
        () => 'archived',
        (error: Error) => error.message
      )
      .finally(() => (settled = true))
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.isFalse(settled)

    await saving.commit()
    assert.equal(await archiving, 'Move or spend the remaining balance first')
  })
})
