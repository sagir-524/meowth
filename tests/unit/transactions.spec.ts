import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { previousDay, today } from '#utils/dates'
import { changeableEntries } from '#services/access/account_access_service'
import { createEntry } from '#services/ledger/ledger_service'
import { entryFormOptions } from '#services/ledger/entry_options_service'
import {
  archivedBalanceWarnings,
  archivedWarning,
  listEntries,
  recentEntries,
} from '#services/ledger/entry_query_service'
import { readFilters } from '#validators/transaction'
import {
  createAccount,
  createCategory,
  createPerson,
  insertEntry,
  loanColumns,
} from '#tests/helpers/ledger'
import { memberFor } from '#tests/helpers/households'

const all = readFilters({ month: 'all' })

test.group('Transaction list service', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('leaves transfers and loans out of the totals', async ({ assert }) => {
    const person = await createPerson()
    const bank = await createAccount()
    const cash = await createAccount({ type: 'cash' })
    const food = await createCategory()
    const details = { date: today(), note: null }
    await createEntry(
      { ...details, type: 'expense', amount: 100, fromAccountId: cash.id, categoryId: food.id },
      memberFor(person)
    )
    await createEntry(
      { ...details, type: 'transfer', amount: 900, fromAccountId: bank.id, toAccountId: cash.id },
      memberFor(person)
    )
    await insertEntry({
      type: 'loan',
      amount: 700,
      date: today(),
      fromAccountId: bank.id,
      createdBy: person.id,
      ...(await loanColumns(person)),
    })

    const list = await listEntries(memberFor(person), all)

    assert.equal(list.pagination.total, 3)
    assert.deepEqual(list.totals, { income: 0, expense: 100 })
  })

  test('uses the same number of queries for one entry as for many', async ({ assert }) => {
    const person = await createPerson()
    const cash = await createAccount({ type: 'cash' })
    const parent = await createCategory()
    const child = await createCategory({ parentId: parent.id })
    const add = () =>
      createEntry(
        {
          type: 'expense',
          amount: 1,
          date: today(),
          note: null,
          fromAccountId: cash.id,
          categoryId: child.id,
        },
        memberFor(person)
      )
    const count = async () => {
      let queries = 0
      const knex = db.connection().getWriteClient()
      const listener = () => queries++
      knex.on('query', listener)
      await listEntries(memberFor(person), all)
      knex.off('query', listener)
      return queries
    }

    await add()
    const one = await count()
    for (let number = 0; number < 5; number++) await add()

    assert.isAbove(one, 0)
    assert.equal(await count(), one)
  })

  test('reads the form options without balances', async ({ assert }) => {
    const person = await createPerson()
    const cash = await createAccount({ type: 'cash', name: 'Z', userId: person.id })
    await createAccount({ type: 'cash', name: 'A', userId: person.id })

    const options = await entryFormOptions(memberFor(person))

    assert.equal(options.ownCashAccountId, cash.id)
    assert.sameMembers(Object.keys(options.accounts[0]), [
      ...['canSpend', 'id', 'name', 'type', 'userId', 'owner'],
    ])
  })

  test('shows entries with one query for each table, however many there are', async ({
    assert,
  }) => {
    const [person, other] = [await createPerson(), await createPerson()]
    const mine = await createAccount({ userId: person.id })
    const theirs = await createAccount({ userId: other.id })
    const parent = await createCategory()
    const category = await createCategory({ parentId: parent.id })
    for (const account of [mine, theirs]) {
      for (const personalForId of [null, person.id, other.id]) {
        await insertEntry({
          ...{ type: 'expense', amount: 5, date: today(), createdBy: account.userId },
          ...{ fromAccountId: account.id, categoryId: category.id, personalForId },
        })
      }
    }
    await insertEntry({
      ...{ type: 'transfer', amount: 5, date: today(), createdBy: other.id },
      ...{ fromAccountId: mine.id, toAccountId: theirs.id },
    })
    const tables: string[] = []
    const count = ({ sql }: { sql: string }) => void tables.push(sql.match(/from "(\w+)"/)![1])
    const knex = db.connection().getReadClient()
    knex.on('query', count)
    const entries = await recentEntries(memberFor(person), 10)
    knex.off('query', count)

    assert.lengthOf(entries, 7)
    assert.deepEqual(tables, ['transactions', 'accounts', 'users', 'categories', 'attachments'])
    // And all of it is there
    const [moved, last] = entries
    assert.deepEqual([moved.toAccount.user.id, moved.category], [other.id, null])
    assert.deepEqual([last.category.parent.id, last.personalFor.id], [parent.id, other.id])
    assert.deepEqual([...changeableEntries(entries)].length, 4)
  })

  test('warns about no active or empty account', async ({ assert }) => {
    const person = await createPerson()
    const active = await createAccount({ openingBalance: 500 })
    const empty = await createAccount({ archivedAt: DateTime.now() })

    assert.deepEqual(
      await archivedBalanceWarnings(memberFor(person), [active.id, empty.id, null]),
      []
    )
  })

  test('warns in one text about every archived account of the entries', async ({ assert }) => {
    const member = memberFor(await createPerson())
    const archivedAt = DateTime.now()
    const bank = await createAccount({ name: 'Bank A', openingBalance: 500, archivedAt })
    const other = await createAccount({ name: 'Bank B', openingBalance: 700, archivedAt })
    const active = await createAccount({ openingBalance: 500 })
    const between = (from: number | null, to: number | null) => ({
      fromAccountId: from,
      toAccountId: to,
    })

    assert.isNull(await archivedWarning(member, [null, undefined, between(active.id, null)]))
    assert.equal(
      await archivedWarning(member, [between(bank.id, active.id), between(null, other.id)]),
      '"Bank A" is archived but now holds ৳5.00. Restore it to include it in your totals. ' +
        '"Bank B" is archived but now holds ৳7.00. Restore it to include it in your totals'
    )
  })

  test('finds the day before across months and years', ({ assert }) => {
    assert.equal(previousDay('2026-03-01'), '2026-02-28')
    assert.equal(previousDay('2027-01-01'), '2026-12-31')
  })
})
