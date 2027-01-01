import Account from '#models/account'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { countCash, createEntry } from '#services/ledger/ledger_service'
import { findBalance } from '#services/accounts/balance_service'
import { today } from '#utils/dates'
import {
  accountOverview,
  archiveAccount,
  createAccount,
  deleteAccount,
  MAX_ACCOUNTS,
  restoreAccount,
  updateAccount,
} from '#services/accounts/account_service'
import {
  createAccount as account,
  createCategory,
  createPerson,
  giveAccess,
  waitForLocks,
} from '#tests/helpers/ledger'
import { createHousehold, joinHousehold } from '#services/households/household_service'
import { createOtherHousehold, firstMember, memberFor } from '#tests/helpers/households'
import type User from '#models/user'
import AccountException from '#exceptions/account_exception'

async function assertRefused(
  assert: Assert,
  field: AccountException['field'],
  message: RegExp,
  write: () => Promise<unknown>
) {
  try {
    await write()
  } catch (error) {
    if (!(error instanceof AccountException)) throw error
    assert.equal(error.field, field)
    assert.match(error.message, message)
    return
  }
  assert.fail('Expected an AccountException')
}

async function spend(accountId: number, amount: number) {
  const [person, category] = [await createPerson(), await createCategory()]
  await giveAccess(await Account.findOrFail(accountId), person, { spend: true })

  return createEntry(
    {
      type: 'expense',
      amount,
      date: today(),
      note: null,
      fromAccountId: accountId,
      categoryId: category.id,
    },
    memberFor(person)
  )
}

const card = { creditLimit: 5_000_000, statementDay: 5, dueDay: 25 }

const TOO_MANY = /^You have 50 accounts, archived ones included/

/** Accounts of this person, without what the service checks. The first is archived. */
async function fill({ id }: User, count: number) {
  await Account.createMany(
    Array.from({ length: count }, (_, at) => ({
      name: `Filled ${at}`,
      type: 'bank' as const,
      userId: id,
      archivedAt: at === 0 ? DateTime.now() : null,
    }))
  )
}

async function accountsOf({ id }: User) {
  const accounts = await Account.query().where('userId', id)
  return accounts.length
}

const add = (person: User, name: string) =>
  createAccount('bank', { name, openingBalance: 0 }, person)

test.group('Accounts, the most a person can have', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('the fiftieth works and the next is refused, counting archived ones', async ({ assert }) => {
    const [person, other] = [await createPerson(), await createPerson()]
    await fill(person, MAX_ACCOUNTS - 1)

    await add(person, 'Fiftieth')
    await assertRefused(assert, 'account', TOO_MANY, () => add(person, 'One more'))

    assert.equal(await accountsOf(person), 50)
    // Only their own count
    await add(other, 'Theirs')
  })

  test('joining a household never fails for it', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const another = await createOtherHousehold('Another')
    const person = await createPerson({ household: null })
    await fill(person, MAX_ACCOUNTS)

    // Nor does it give another one, as they have accounts
    await joinHousehold(household.id, person)
    await joinHousehold(another.household.id, person)
    await createHousehold({ name: 'Own' }, person)

    assert.equal(await accountsOf(person), MAX_ACCOUNTS)
  })
})

test.group('Account service', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('keeps only the fields of the type', async ({ assert }) => {
    const person = await createPerson()

    const bank = await createAccount(
      'bank',
      { name: '  City  ', openingBalance: -100, ...card },
      person
    )

    assert.equal(bank.name, 'City')
    assert.equal(bank.openingBalance, -100)
    assert.isNotOk(bank.creditLimit)
  })

  test('stores the amount owed on a card as a negative balance', async ({ assert }) => {
    const person = await createPerson()
    const owing = await createAccount('card', { name: 'A', amountOwed: 12_345, ...card }, person)
    const clear = await createAccount('card', { name: 'B', amountOwed: 0, ...card }, person)

    assert.strictEqual(owing.openingBalance, -12_345)
    assert.strictEqual(clear.openingBalance, 0)
  })

  test('stores an overpaid card as a positive balance', async ({ assert }) => {
    const person = await createPerson()
    const visa = await createAccount('card', { name: 'A', amountOwed: -700, ...card }, person)
    assert.equal(visa.openingBalance, 700)

    await updateAccount(visa.id, { name: 'A', amountOwed: 300, ...card }, memberFor(person))
    await visa.refresh()
    assert.equal(visa.openingBalance, -300)
  })

  test('refuses a name that its owner uses already, but not one of another person', async ({
    assert,
  }) => {
    const [person, other] = [await createPerson(), await createPerson()]
    await createAccount('cash', { name: 'Purse', openingBalance: 0 }, person)

    await assertRefused(assert, 'name', /already has this name/, () =>
      createAccount('bank', { name: 'PURSE', openingBalance: 0 }, person)
    )
    const same = await createAccount('bank', { name: 'PURSE', openingBalance: 0 }, other)
    assert.equal(same.userId, other.id)
  })

  test('gives an account to the person who adds it, several cash ones too', async ({ assert }) => {
    const person = await createPerson()

    for (const type of ['bank', 'wallet', 'cash', 'cash'] as const) {
      const name = `Own ${Math.random()}`
      const added = await createAccount(type, { name, openingBalance: 0 }, person)
      assert.equal(added.userId, person.id)
    }
    const visa = await createAccount('card', { name: 'Visa', amountOwed: 0, ...card }, person)
    assert.equal(visa.userId, person.id)
  })

  test('lets nobody else change an account by default', async ({ assert }) => {
    const [owner, other] = [await createPerson(), await createPerson()]
    const bank = await account({ name: 'City', userId: owner.id })
    const old = await account({ userId: owner.id, archivedAt: DateTime.now() })

    const writes = [
      () => updateAccount(bank.id, { name: 'X', openingBalance: 9 }, memberFor(other)),
      () => archiveAccount(bank.id, memberFor(other)),
      () => restoreAccount(old.id, memberFor(other)),
    ]
    // To them, a private account is not there at all
    for (const write of [...writes, () => deleteAccount(bank.id, memberFor(other))]) {
      await assert.rejects(write, 'Row not found')
    }
    for (const one of [bank, old]) await giveAccess(one, other, { view: true })
    for (const write of writes) {
      await assertRefused(assert, 'account', /You cannot change/, write)
    }
    await assertRefused(assert, 'account', /Only its owner can delete/, () =>
      deleteAccount(bank.id, memberFor(other))
    )

    await bank.refresh()
    await old.refresh()
    assert.deepEqual([bank.name, bank.openingBalance, bank.archivedAt], ['City', 0, null])
    assert.isNotNull(old.archivedAt)

    const changed = await updateAccount(bank.id, { name: 'X', openingBalance: 9 }, memberFor(owner))
    assert.deepEqual([changed.name, changed.userId], ['X', owner.id])
  })

  test('archives only an empty account', async ({ assert }) => {
    const person = await createPerson()
    const bank = await account({ openingBalance: 500, userId: person.id })

    await assertRefused(assert, 'account', /remaining balance first/, () =>
      archiveAccount(bank.id, memberFor(person))
    )

    await spend(bank.id, 500)
    const archived = await archiveAccount(bank.id, memberFor(person))
    assert.isNotNull(archived.archivedAt)

    await assertRefused(assert, 'account', /Restore this account/, () =>
      updateAccount(bank.id, { name: 'X', openingBalance: 9 }, memberFor(person))
    )
    const restored = await restoreAccount(bank.id, memberFor(person))
    assert.isNull(restored.archivedAt)
  })

  test('refuses to restore when the name is taken', async ({ assert }) => {
    const person = await createPerson()
    const bank = await account({ name: 'City', userId: person.id })
    await archiveAccount(bank.id, memberFor(person))
    await account({ name: 'city' })

    await assertRefused(assert, 'account', /"City" cannot be restored.*name/, () =>
      restoreAccount(bank.id, memberFor(person))
    )
  })

  test('deletes only an account without entries', async ({ assert }) => {
    const person = await createPerson()
    const unused = await account({ openingBalance: 100, userId: person.id })
    const used = await account({ userId: person.id })
    await spend(used.id, 100)

    await deleteAccount(unused.id, memberFor(person))
    assert.isNull(await Account.find(unused.id))
    await assertRefused(assert, 'account', /only be archived/, () =>
      deleteAccount(used.id, memberFor(person))
    )
  })

  test('throws "row not found" for an id that does not exist', async ({ assert }) => {
    const person = await createPerson()
    for (const id of [0, 999_999, 99_999_999_999]) {
      await assert.rejects(() => archiveAccount(id, memberFor(person)), 'Row not found')
    }
  })

  test('totals money and card debt apart, without archived accounts', async ({ assert }) => {
    const { totals: before } = await accountOverview(await firstMember())
    const bank = await account({ openingBalance: 10_000 })
    await account({ type: 'wallet', openingBalance: -1_000 })
    await account({ type: 'card', openingBalance: -4_000, ...card })
    await account({ type: 'card', openingBalance: 900, ...card })
    const person = await createPerson()
    const gone = await account({ userId: person.id })
    await archiveAccount(gone.id, memberFor(person))
    await spend(bank.id, 2_000)

    const { totals, accounts } = await accountOverview(await firstMember())

    assert.equal(totals.money - before.money, 7_000)
    assert.equal(totals.cardsOwed - before.cardsOwed, 4_000)
    assert.isTrue(accounts.find((item) => item.account.id === bank.id)!.hasEntries)
    // Only its owner knows of it, and only they are told whether it has entries
    const theirs = await accountOverview(memberFor(person))
    assert.isUndefined(accounts.find((item) => item.account.id === gone.id))
    await giveAccess(gone, await firstMember(), { view: true })
    const { accounts: known } = await accountOverview(await firstMember())
    assert.isNull(known.find((item) => item.account.id === gone.id)!.hasEntries)
    assert.isFalse(theirs.accounts.find((item) => item.account.id === gone.id)!.hasEntries)
  })

  test('counting cash makes the balance match', async ({ assert }) => {
    const person = await createPerson()
    const cash = await account({ type: 'cash', openingBalance: 500, userId: person.id })

    await countCash({ accountId: cash.id, countedAmount: 200 }, memberFor(person))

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
    await db.from('households').delete()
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
      memberFor(person),
      { client: saving }
    )

    let settled = false
    const archiving = archiveAccount(bank.id, { ...memberFor(person), id: bank.userId })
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

  test('two accounts at once at the limit give only one', async ({ assert }) => {
    const person = await createPerson()
    await fill(person, MAX_ACCOUNTS - 1)

    // Holds the person's row, so that both are surely waiting at the same time
    const client = await db.transaction()
    await client.from('users').where('id', person.id).forUpdate().select('id')
    const both = Promise.allSettled([add(person, 'One'), add(person, 'Two')])
    await waitForLocks(2)
    await client.commit()
    const results = await both

    assert.sameMembers(
      results.map(({ status }) => status),
      ['fulfilled', 'rejected']
    )
    const refused = results.find((result) => result.status === 'rejected')!
    assert.instanceOf((refused as PromiseRejectedResult).reason, AccountException)
    assert.equal(await accountsOf(person), MAX_ACCOUNTS)
  })
})
