import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import type { PostgreConfig } from '@adonisjs/lucid/types/database'
import databaseConfig from '#config/database'

/**
 * Runs the real migrations in a PostgreSQL schema of its own inside the test
 * database, over a connection that sees no other. The suite's tables stay as
 * they are.
 */
const SCHEMA = 'migration_test'

/** The first migration about households. It and all later ones are rolled back first. */
const FIRST = 'database/migrations/1798502400000_create_households_table'

/** The one that gives each household its own categories */
const CATEGORIES = 'database/migrations/1798502400003_add_household_to_categories'

/** Where account names stopped being unique among everyone, and entries got a household next */
const ACCOUNTS = 'database/migrations/1798502400004_make_account_names_unique_per_owner'
const ENTRIES = 'database/migrations/1798502400005_add_household_to_transactions'

/** Where scheduled costs got a household, and loans next */
const COSTS = 'database/migrations/1798502400006_add_household_to_scheduled_items'

/** Where savings targets got a person */
const TARGETS = 'database/migrations/1798502400008_add_user_to_savings_targets'

/** Where alerts got a household, and the days of reminders next */
const ALERTS = 'database/migrations/1798502400009_add_household_to_notifications'
const DAYS = 'database/migrations/1798502400010_add_household_to_reminder_days'

/** Where alerts about invitations came */
const INVITED = 'database/migrations/1798502400014_add_invitations_to_notifications'

/** Where people got a confirmed address, and links in mails next */
const VERIFIED = 'database/migrations/1798502400011_add_email_verified_at_to_users'

/** Where members can leave, and rows that name them are refused next */
const LEAVING = 'database/migrations/1798502400017_add_left_at_to_household_members'

test.group('Households migration', (group) => {
  group.each.timeout(30_000)

  group.each.setup(async () => {
    await db.rawQuery(`drop schema if exists ${SCHEMA} cascade`)
    await db.rawQuery(`create schema ${SCHEMA}`)
    const config = databaseConfig.connections.pg as PostgreConfig
    db.manager.add(SCHEMA, { ...config, searchPath: [SCHEMA] })

    return async () => {
      await db.manager.release(SCHEMA)
      await db.rawQuery(`drop schema ${SCHEMA} cascade`)
    }
  })

  const rows = (table: string) => db.connection(SCHEMA).from(table).select('*').orderBy('id')

  async function migrate(direction: 'up' | 'down', step?: number) {
    const runner = new MigrationRunner(db, app, { direction, step, connectionName: SCHEMA })
    await runner.run()
    if (runner.error) throw runner.error
  }

  /** Rolls back this migration and all later ones */
  async function rollBackFrom(first: string) {
    const done = await rows('adonis_schema')
    await migrate('down', done.filter(({ name }) => name >= first).length)
  }

  /** Back to how the app was before households */
  async function rollBack() {
    await rollBackFrom(FIRST)
    const { rows: tables } = await db
      .connection(SCHEMA)
      .rawQuery(`select to_regclass('households') as households, to_regclass('loans') as loans`)
    if (tables[0].households || !tables[0].loans) throw new Error('Rolled back the wrong ones')
  }

  test('creates no household without users', async ({ assert }) => {
    await migrate('up')
    await rollBack()

    await migrate('up')

    assert.lengthOf(await rows('households'), 0)
    assert.lengthOf(await rows('household_members'), 0)
  })

  test('puts two users in "Home", owned by the first, and can go back', async ({ assert }) => {
    await migrate('up')
    await rollBack()
    const now = new Date()
    const people = ['first@example.com', 'second@example.com'].map((email) => ({
      email,
      password: 'hash',
      created_at: now,
    }))
    await db.connection(SCHEMA).table('users').multiInsert(people)
    const [first, second] = await rows('users')

    await migrate('up')

    const households = await rows('households')
    assert.lengthOf(households, 1)
    const [home] = households
    assert.equal(home.name, 'Home')
    assert.equal(home.owner_id, first.id)
    const members = await rows('household_members')
    assert.deepEqual(
      members.map((member) => [member.household_id, member.user_id]),
      [
        [home.id, first.id],
        [home.id, second.id],
      ]
    )
    const users = await rows('users')
    assert.deepEqual(
      users.map((user) => user.current_household_id),
      [home.id, home.id]
    )

    await rollBack()
    const before = await rows('users')
    assert.deepEqual(before, [first, second])
  })

  const insert = async (table: string, fields: Record<string, unknown>) => {
    const now = new Date()
    const [row] = await db
      .connection(SCHEMA)
      .table(table)
      .insert({ ...fields, created_at: now, updated_at: now })
      .returning('id')

    return row.id as number
  }

  const addUser = (email: string) => insert('users', { email, password: 'hash' })

  test('deletes the categories when there is nobody, and brings back the built-in ones', async ({
    assert,
  }) => {
    await migrate('up')
    await rollBack()
    const food = await insert('categories', { name: 'Food', kind: 'expense' })
    await insert('categories', { name: 'Groceries', kind: 'expense', parent_id: food })

    await migrate('up')
    assert.lengthOf(await rows('categories'), 0)

    await rollBack()
    const found = await rows('categories')
    assert.deepEqual(found.map((category) => category.system_key).sort(), [
      'bank_charges',
      'unrecorded_cash_expense',
      'unrecorded_cash_income',
    ])
  })

  test('gives the categories and their limits to "Home", and can go back', async ({ assert }) => {
    await migrate('up')
    await rollBack()
    await addUser('first@example.com')
    await addUser('second@example.com')
    const food = await insert('categories', { name: 'Food', kind: 'expense' })
    await insert('categories', { name: 'Groceries', kind: 'expense', parent_id: food })
    await insert('category_limits', { category_id: food, from_month: '2026-01', amount: 500 })
    await insert('budgets', { category_id: food, month: '2026-02', amount: 700 })
    const before = await rows('categories')

    await migrate('up')

    const [home] = await rows('households')
    const found = await rows('categories')
    assert.lengthOf(found, 5)
    assert.deepEqual(
      found.map((category) => category.household_id),
      Array(5).fill(home.id)
    )
    assert.lengthOf(await rows('category_limits'), 1)
    assert.lengthOf(await rows('budgets'), 1)

    await rollBackFrom(CATEGORIES)
    assert.deepEqual(await rows('categories'), before)
    assert.lengthOf(await rows('category_limits'), 1)
    assert.lengthOf(await rows('budgets'), 1)
  })

  test('refuses to guess which household the categories belong to', async ({ assert }) => {
    await migrate('up')
    await rollBackFrom(CATEGORIES)
    const user = await addUser('first@example.com')

    // Someone, but no household
    await assert.rejects(() => migrate('up'), /Cannot tell which household/)

    await insert('households', { name: 'Home', owner_id: user })
    await insert('households', { name: 'Office', owner_id: user })
    await assert.rejects(() => migrate('up'), /Cannot tell which household/)
    assert.lengthOf(await rows('categories'), 3)
  })

  test('goes back with several households, keeping what entries use', async ({ assert }) => {
    await migrate('up')
    const user = await addUser('first@example.com')
    const [home, office] = [
      await insert('households', { name: 'Home', owner_id: user }),
      await insert('households', { name: 'Office', owner_id: user }),
    ]
    for (const household of [home, office]) {
      await db
        .connection(SCHEMA)
        .table('household_members')
        .insert({ household_id: household, user_id: user, created_at: new Date() })
    }
    const account = await insert('accounts', { name: 'Bank', type: 'bank', user_id: user })
    const add = (householdId: number, name: string, fields: Record<string, unknown> = {}) =>
      insert('categories', { household_id: householdId, name, kind: 'expense', ...fields })
    const charges = await add(home, 'Bank charges', { system_key: 'bank_charges' })
    await add(home, 'Food')
    const otherCharges = await add(office, 'Bank charges', { system_key: 'bank_charges' })
    const food = await add(office, 'Food')
    const groceries = await add(office, 'Groceries', { parent_id: food })
    const unused = await add(office, 'Rent')
    await add(office, 'Deposit', { parent_id: unused })
    for (const category of [otherCharges, groceries]) {
      await insert('transactions', {
        type: 'expense',
        amount: 100,
        date: '2026-01-01',
        household_id: office,
        from_account_id: account,
        from_owner_id: user,
        category_id: category,
        created_by: user,
      })
    }

    await rollBackFrom(CATEGORIES)

    const entries = await rows('transactions')
    assert.deepEqual(
      entries.map((entry) => entry.category_id),
      [charges, groceries]
    )
    const found = await rows('categories')
    assert.deepEqual(
      found.map(({ name, system_key: key, archived_at: archived }) => [
        name,
        key,
        archived !== null,
      ]),
      [
        ['Bank charges', 'bank_charges', false],
        ['Food', null, false],
        ['Food', null, true],
        ['Groceries', null, true],
        ['Unrecorded cash', 'unrecorded_cash_expense', false],
        ['Unrecorded cash', 'unrecorded_cash_income', false],
      ]
    )
  })

  /** Every account's balance, by id, in SQL that knows nothing of households */
  async function balances() {
    const { rows: found } = await db.connection(SCHEMA).rawQuery(
      `select id, opening_balance
          + coalesce((select sum(amount) from transactions where to_account_id = accounts.id), 0)
          - coalesce((select sum(amount) from transactions where from_account_id = accounts.id), 0)
          as balance
        from accounts order by id`
    )
    return found.map((row: { id: number; balance: number }) => [row.id, row.balance])
  }

  test('gives entries of every type to "Home" with their owners, and keeps every balance', async ({
    assert,
  }) => {
    await migrate('up')
    await rollBack()
    const [first, second] = [
      await addUser('first@example.com'),
      await addUser('second@example.com'),
    ]
    const account = (name: string, user: number, balance: number) =>
      insert('accounts', { name, type: 'bank', user_id: user, opening_balance: balance })
    const bank = await account('Bank', first, 100_000)
    const cash = await account('Cash', second, 5_000)
    const unused = await account('Unused', second, 70)
    const food = await insert('categories', { name: 'Food', kind: 'expense' })
    const salary = await insert('categories', { name: 'Salary', kind: 'income' })
    const loan = await insert('loans', {
      person: 'Rahim',
      direction: 'lent',
      amount: 900,
      date: '2026-01-01',
      created_by: first,
    })
    const add = (type: string, amount: number, fields: Record<string, unknown>) =>
      insert('transactions', { type, amount, date: '2026-01-02', created_by: second, ...fields })
    await add('expense', 1_000, { from_account_id: bank, category_id: food })
    await add('income', 20_000, { to_account_id: cash, category_id: salary })
    await add('transfer', 3_000, { from_account_id: bank, to_account_id: cash })
    await add('loan', 900, { from_account_id: cash, loan_id: loan, loan_part: 'opening' })
    await add('loan', 400, { to_account_id: bank, loan_id: loan, loan_part: 'repayment' })
    const expected = [
      // 100,000 - 1,000 - 3,000 + 400
      [bank, 96_400],
      // 5,000 + 20,000 + 3,000 - 900
      [cash, 27_100],
      [unused, 70],
    ]
    const before = await rows('transactions')
    assert.deepEqual(await balances(), expected)

    await migrate('up')

    assert.deepEqual(await balances(), expected)
    const [home] = await rows('households')
    const entries = await rows('transactions')
    assert.deepEqual(
      entries.map((row) => [row.type, row.household_id, row.from_owner_id, row.to_owner_id]),
      [
        ['expense', home.id, first, null],
        ['income', home.id, null, second],
        ['transfer', home.id, first, second],
        ['loan', home.id, second, null],
        ['loan', home.id, null, first],
      ]
    )

    await rollBackFrom(ENTRIES)
    assert.deepEqual(await rows('transactions'), before)
    assert.deepEqual(await balances(), expected)
  })

  /** "Home" and "Office", each with its owner, account and category */
  async function twoHouseholds() {
    const make = async (name: string, email: string, accounts: string[]) => {
      const user = await addUser(email)
      const household = await insert('households', { name, owner_id: user })
      await db
        .connection(SCHEMA)
        .table('household_members')
        .insert({ household_id: household, user_id: user, created_at: new Date() })
      const ids: number[] = []
      for (const account of accounts) {
        ids.push(
          await insert('accounts', {
            name: account,
            type: 'bank',
            user_id: user,
            opening_balance: 1_000,
          })
        )
      }
      const category = await insert('categories', {
        household_id: household,
        name: 'Food',
        kind: 'expense',
      })
      await insert('transactions', {
        type: 'expense',
        amount: 100,
        date: '2026-01-01',
        household_id: household,
        from_account_id: ids[0],
        from_owner_id: user,
        category_id: category,
        created_by: user,
      })

      return { user, household, accounts: ids }
    }

    return [
      await make('Home', 'first@example.com', ['City Bank', 'City Bank 2']),
      await make('Office', 'second@example.com', ['CITY bank', 'Purse']),
    ]
  }

  test('goes back with two households, numbering account names that clash', async ({ assert }) => {
    await migrate('up')
    const [home, office] = await twoHouseholds()
    // An archived one may share a name before and after
    await insert('accounts', {
      name: 'Purse',
      type: 'bank',
      user_id: home.user,
      archived_at: new Date(),
    })
    const before = await balances()

    await rollBackFrom(ACCOUNTS)

    assert.deepEqual(await balances(), before)
    const accounts = await rows('accounts')
    assert.deepEqual(
      accounts.map(({ name, user_id: user }) => [name, user]),
      [
        ['City Bank', home.user],
        ['City Bank 2', home.user],
        // "2" is taken
        ['CITY bank 3', office.user],
        ['Purse', office.user],
        ['Purse', home.user],
      ]
    )
    assert.lengthOf(await rows('transactions'), 2)
    // The old rules are back
    const again = insert('accounts', { name: 'purse', type: 'bank', user_id: home.user })
    await assert.rejects(() => again, /accounts_active_name_unique/)
    await rollBack()
    assert.deepEqual(await balances(), before)
  })

  test('refuses to guess which household entries belong to', async ({ assert }) => {
    await migrate('up')
    await twoHouseholds()
    await rollBackFrom(ENTRIES)

    await assert.rejects(() => migrate('up'), /Cannot tell which household the entries belong to/)
    const [entry] = await rows('transactions')
    assert.notProperty(entry, 'household_id')

    // Without entries there is nothing to guess
    await db.connection(SCHEMA).from('transactions').delete()
    await migrate('up')
  })

  test('refuses entries of someone who is not in the one household', async ({ assert }) => {
    await migrate('up')
    const [, office] = await twoHouseholds()
    await rollBackFrom(ENTRIES)
    // Only "Home" is left, without the owner of the other account
    const connection = db.connection(SCHEMA)
    const [food] = await connection.from('categories').where('household_id', '<>', office.household)
    await connection
      .from('transactions')
      .where('created_by', office.user)
      .update({ category_id: food.id })
    await connection.from('households').where('id', office.household).delete()

    await assert.rejects(() => migrate('up'), /transactions_\w+_member_foreign/)
  })

  const lend = (user: number, fields: Record<string, unknown> = {}) =>
    insert('loans', {
      person: 'Rahim',
      direction: 'lent',
      amount: 900,
      date: '2026-01-01',
      created_by: user,
      ...fields,
    })

  /** Rent from 31 January 2026, next due on 31 March unless given otherwise */
  const plan = (category: number, user: number, fields: Record<string, unknown> = {}) =>
    insert('scheduled_items', {
      name: 'Rent',
      amount: 100,
      category_id: category,
      frequency: 'monthly',
      anchor_on: '2026-01-31',
      next_due_on: '2026-03-31',
      created_by: user,
      ...fields,
    })

  const pay = (item: number, dueOn: string, transaction: number | null) =>
    insert('scheduled_payments', {
      scheduled_item_id: item,
      due_on: dueOn,
      transaction_id: transaction,
    })

  test('gives scheduled costs, their payments and loans to "Home", and can go back', async ({
    assert,
  }) => {
    await migrate('up')
    await rollBack()
    const first = await addUser('first@example.com')
    const second = await addUser('second@example.com')
    const bank = await insert('accounts', { name: 'Bank', type: 'bank', user_id: second })
    const food = await insert('categories', { name: 'Food', kind: 'expense' })
    const rent = await plan(food, first, { account_id: bank })
    await plan(food, second)
    const spent = await insert('transactions', {
      type: 'expense',
      amount: 100,
      date: '2026-01-31',
      from_account_id: bank,
      category_id: food,
      created_by: first,
    })
    await pay(rent, '2026-01-31', spent)
    // Its expense was deleted
    await pay(rent, '2026-02-28', null)
    const loan = await lend(first)
    await insert('transactions', {
      type: 'loan',
      amount: 900,
      date: '2026-01-01',
      from_account_id: bank,
      loan_id: loan,
      loan_part: 'opening',
      created_by: first,
    })
    await lend(second, { predates_app: true })
    const tables = ['scheduled_items', 'scheduled_payments', 'loans']
    const everything = () => Promise.all(tables.map((table) => rows(table)))
    const before = await everything()

    await migrate('up')

    const [home] = await rows('households')
    const [items, payments, loans] = await everything()
    assert.deepEqual(
      items.map((row) => [row.household_id, row.account_id, row.account_owner_id]),
      [
        [home.id, bank, second],
        [home.id, null, null],
      ]
    )
    // Nothing else changed
    const known = before.map((table) => table.map((row) => Object.keys(row)))
    const again = [items, payments, loans].map((table, index) =>
      table.map((row, at) => Object.fromEntries(known[index][at].map((key) => [key, row[key]])))
    )
    assert.deepEqual(again, before)
    assert.deepEqual(
      [...payments, ...loans].map((row) => row.household_id),
      Array(4).fill(home.id)
    )

    await rollBackFrom(COSTS)
    assert.deepEqual(await everything(), before)
    await migrate('up')
    assert.deepEqual(await everything(), [items, payments, loans])

    // All the way back, and the old rule: deleting an account only clears it.
    // Only the last batch is rolled back at once, so this takes two steps.
    await rollBackFrom(COSTS)
    await rollBack()
    assert.deepEqual(await everything(), before)
    const unused = await insert('accounts', { name: 'Unused', type: 'bank', user_id: first })
    await db
      .connection(SCHEMA)
      .from('scheduled_items')
      .where('id', rent)
      .update({ account_id: unused })
    await db.connection(SCHEMA).from('accounts').where('id', unused).delete()
    const [cleared] = await rows('scheduled_items')
    assert.isNull(cleared.account_id)
  })

  test('sorts out what two households shared', async ({ assert }) => {
    await migrate('up')
    const [home, office] = await twoHouseholds()
    await rollBackFrom(COSTS)
    const connection = db.connection(SCHEMA)
    const [foodAtHome] = await connection.from('categories').where('household_id', home.household)
    const officeCategories = await connection
      .from('categories')
      .where('household_id', office.household)
    const officeFood = officeCategories[0].id
    const entries = await rows('transactions')
    const [homeEntry, officeEntry] = entries.map((row) => row.id)

    // Someone who is in both, and joined the office first
    const both = await addUser('both@example.com')
    for (const household of [office.household, home.household]) {
      await connection
        .table('household_members')
        .insert({ household_id: household, user_id: both, created_at: new Date() })
    }

    // Made at home, and then changed at the office, which gave it its category
    const moved = await plan(officeFood, home.user, { account_id: home.accounts[0] })
    await pay(moved, '2026-01-31', homeEntry)
    await pay(moved, '2026-02-28', null)
    // A one-off that was paid at the office
    const once = await plan(officeFood, office.user, {
      frequency: 'once',
      next_due_on: null,
      account_id: office.accounts[1],
    })
    const fine = await plan(foodAtHome.id, both, { account_id: home.accounts[1] })
    await pay(fine, '2026-02-28', null)
    await pay(once, '2026-01-31', officeEntry)

    await lend(both, { predates_app: true })
    const repaid = await lend(both, { predates_app: true })
    await insert('transactions', {
      type: 'loan',
      amount: 100,
      date: '2026-01-02',
      household_id: home.household,
      to_account_id: home.accounts[0],
      to_owner_id: home.user,
      loan_id: repaid,
      loan_part: 'repayment',
      created_by: both,
    })
    const before = await balances()

    await migrate('up')

    const items = await rows('scheduled_items')
    assert.deepEqual(
      items.map((row) => [
        row.id,
        row.household_id,
        row.account_id,
        row.account_owner_id,
        row.created_by,
        row.anchor_on,
        row.next_due_on,
      ]),
      [
        // Without the account and the person of the other household. It starts at
        // its next date, so that 31 January is not due again.
        [moved, office.household, null, null, office.user, '2026-03-31', '2026-03-31'],
        [once, office.household, office.accounts[1], office.user, office.user, '2026-01-31', null],
        [fine, home.household, home.accounts[1], home.user, both, '2026-01-31', '2026-03-31'],
      ]
    )
    const payments = await rows('scheduled_payments')
    assert.deepEqual(
      payments.map((row) => [row.scheduled_item_id, row.household_id, row.transaction_id]),
      [
        [moved, office.household, null],
        [fine, home.household, null],
        [once, office.household, officeEntry],
      ]
    )
    const loans = await rows('loans')
    assert.deepEqual(
      loans.map((row) => row.household_id),
      // Without entries, the first household that the person joined
      [office.household, home.household]
    )
    assert.lengthOf(await rows('transactions'), 3)
    assert.deepEqual(await balances(), before)

    // Back with two households, and all the way
    await rollBackFrom(COSTS)
    assert.lengthOf(await rows('scheduled_items'), 3)
    assert.lengthOf(await rows('loans'), 2)
    await rollBack()
    assert.deepEqual(await balances(), before)
  })

  test('refuses a loan without entries of someone without a household', async ({ assert }) => {
    await migrate('up')
    await rollBackFrom(COSTS)
    await lend(await addUser('first@example.com'), { predates_app: true })

    await assert.rejects(() => migrate('up'), /Cannot tell which household the loans belong to/)
    const [loan] = await rows('loans')
    assert.notProperty(loan, 'household_id')
  })

  const target = (fromMonth: string, amount: number | null, userId?: number) =>
    insert('savings_targets', {
      from_month: fromMonth,
      amount,
      ...(userId ? { user_id: userId } : {}),
    })

  const targets = async () => {
    const found = await rows('savings_targets')
    return found.map((row) => [row.from_month, row.amount && Number(row.amount)])
  }

  const owners = async () => {
    const found = await rows('savings_targets')
    return found.map((row) => row.user_id)
  }

  test('gives the savings targets to the first person, and can go back', async ({ assert }) => {
    await migrate('up')
    await rollBackFrom(TARGETS)
    const first = await addUser('first@example.com')
    await addUser('second@example.com')
    await target('2026-01', 500)
    await target('2026-03', null)

    await migrate('up')
    assert.deepEqual(await owners(), [first, first])
    assert.deepEqual(await targets(), [
      ['2026-01', 500],
      ['2026-03', null],
    ])

    await rollBackFrom(TARGETS)
    assert.deepEqual(await targets(), [
      ['2026-01', 500],
      ['2026-03', null],
    ])
    const [row] = await rows('savings_targets')
    assert.notProperty(row, 'user_id')
    await assert.rejects(() => target('2026-01', 1), /savings_targets_from_month_unique/)
  })

  test('keeps the targets of one person when going back', async ({ assert }) => {
    await migrate('up')
    const none = await addUser('none@example.com')
    const first = await addUser('first@example.com')
    const second = await addUser('second@example.com')
    await target('2026-02', 900, second)
    await target('2026-01', 500, first)
    await target('2026-02', 600, first)
    await target('2026-04', 700, second)
    assert.isBelow(none, first)

    await rollBackFrom(TARGETS)

    // Those of the first who has any, and no month of anyone else
    assert.deepEqual(await targets(), [
      ['2026-01', 500],
      ['2026-02', 600],
    ])
  })

  test('deletes the savings targets when there is nobody', async ({ assert }) => {
    await migrate('up')
    await rollBackFrom(TARGETS)
    await target('2026-01', 500)

    await migrate('up')

    assert.lengthOf(await rows('savings_targets'), 0)
  })

  /** Tables without "updated_at", and some without "created_at" */
  const add = async (table: string, fields: Record<string, unknown>) => {
    const [row] = await db.connection(SCHEMA).table(table).insert(fields).returning('id')
    return row.id as number
  }

  const join = (household: number, user: number) =>
    add('household_members', { household_id: household, user_id: user, created_at: new Date() })

  const limitAlert = (user: number, fields: Record<string, unknown> = {}) =>
    add('notifications', {
      kind: 'limit',
      category_name: 'Food',
      expense_category_name: 'Food',
      amount: 1,
      total: 1,
      limit_amount: 1,
      month: '2026-01',
      created_by: user,
      created_at: new Date(),
      ...fields,
    })

  const reminder = (kind: 'cost_due' | 'card_due', fields: Record<string, unknown> = {}) =>
    add('notifications', {
      kind,
      name: 'Rent',
      amount: 1,
      due_on: '2026-01-31',
      made_on: '2026-01-31',
      created_at: new Date(),
      ...fields,
    })

  /** Gives alerts to people as it was until now, with push on for each: to everyone */
  async function giveToAll(alerts: number[], users: number[]) {
    for (const user of users) {
      const device = await add('push_subscriptions', {
        user_id: user,
        endpoint: `https://push.example.com/${user}`,
        p256dh: 'key',
        auth: 'secret',
        created_at: new Date(),
      })
      for (const alert of alerts) {
        await add('notification_recipients', { notification_id: alert, user_id: user })
        await add('push_deliveries', {
          notification_id: alert,
          push_subscription_id: device,
          next_attempt_at: new Date(),
          expires_at: new Date(),
        })
      }
    }
  }

  /** [alert, person] of what is saved, and of what is yet to be sent */
  async function whoHas() {
    const connection = db.connection(SCHEMA)
    const recipients = await rows('notification_recipients')
    const deliveries = await connection
      .from('push_deliveries')
      .join('push_subscriptions', 'push_subscriptions.id', 'push_subscription_id')
      .select('notification_id', 'user_id')
    const pairs = (found: { notification_id: number; user_id: number }[]) =>
      found
        .map((row) => [row.notification_id, row.user_id])
        .sort(([a, b], [c, d]) => a - c || b - d)

    return { saved: pairs(recipients), pushes: pairs(deliveries) }
  }

  test('gives alerts to their household, and only its members keep them', async ({ assert }) => {
    await migrate('up')
    const [home, office] = await twoHouseholds()
    await rollBackFrom(ALERTS)
    const connection = db.connection(SCHEMA)
    // Someone in both, and someone without a household
    const both = await addUser('both@example.com')
    for (const household of [home.household, office.household]) await join(household, both)
    const nobody = await addUser('nobody@example.com')
    const [homeEntry, officeEntry] = await rows('transactions')
    const [, officeFood] = await rows('categories')
    const item = await plan(officeFood.id, office.user, { household_id: office.household })
    const card = await insert('accounts', {
      name: 'Visa',
      type: 'card',
      user_id: office.user,
      credit_limit: 1,
      statement_day: 1,
      due_day: 2,
    })
    const byEntry = await limitAlert(home.user, { transaction_id: homeEntry.id })
    const byCategory = await limitAlert(office.user, { category_id: officeFood.id })
    const byBoth = await limitAlert(office.user, {
      transaction_id: officeEntry.id,
      category_id: officeFood.id,
    })
    const byCost = await reminder('cost_due', { scheduled_item_id: item })
    const byCard = await reminder('card_due', { account_id: card })
    // Nobody can tell whose these are
    const lost = [
      await limitAlert(home.user),
      await reminder('cost_due'),
      await reminder('card_due'),
    ]
    const kept = [byEntry, byCategory, byBoth, byCost, byCard]
    await giveToAll([...kept, ...lost], [home.user, office.user, both, nobody])
    const before = await rows('notifications')

    await migrate('up')

    const alerts = await rows('notifications')
    assert.deepEqual(
      alerts.map((row) => [row.id, row.household_id]),
      [
        [byEntry, home.household],
        [byCategory, office.household],
        [byBoth, office.household],
        [byCost, office.household],
        [byCard, null],
      ]
    )
    const expected = [
      [byEntry, home.user],
      [byEntry, both],
      [byCategory, office.user],
      [byCategory, both],
      [byBoth, office.user],
      [byBoth, both],
      [byCost, office.user],
      [byCost, both],
      // Its owner alone
      [byCard, office.user],
    ]
    assert.deepEqual(await whoHas(), { saved: expected, pushes: expected })

    // Back: whoever has one keeps it, and nobody else gets it again
    await rollBackFrom(ALERTS)
    assert.deepEqual(
      await rows('notifications'),
      before.filter(({ id }) => kept.includes(id))
    )
    assert.deepEqual(await whoHas(), { saved: expected, pushes: expected })
    // With the old rules: any category will do, and deleting it clears the link
    await connection
      .from('notifications')
      .where('id', byEntry)
      .update({ category_id: officeFood.id })
    await connection.from('scheduled_items').where('id', item).delete()
    const [cleared] = await connection.from('notifications').where('id', byCost)
    assert.isNull(cleared.scheduled_item_id)
  })

  test('gives alerts without any link to the only household', async ({ assert }) => {
    await migrate('up')
    await rollBackFrom(ALERTS)
    const [first, second, other] = [
      await addUser('first@example.com'),
      await addUser('second@example.com'),
      await addUser('other@example.com'),
    ]
    const home = await insert('households', { name: 'Home', owner_id: first })
    await join(home, first)
    await join(home, second)
    const alerts = [await limitAlert(first), await reminder('cost_due')]
    // Without its card, even one household does not say whose it was
    await reminder('card_due')
    await giveToAll(alerts, [first, second, other])

    await migrate('up')

    const found = await rows('notifications')
    assert.deepEqual(
      found.map((row) => [row.id, row.household_id]),
      alerts.map((id) => [id, home])
    )
    const { saved } = await whoHas()
    assert.deepEqual(
      saved,
      alerts.flatMap((id) => [
        [id, first],
        [id, second],
      ])
    )
  })

  test('carries the days of reminders over to every household and the cards', async ({
    assert,
  }) => {
    await migrate('up')
    await rollBackFrom(DAYS)
    const user = await addUser('first@example.com')
    const home = await insert('households', { name: 'Home', owner_id: user })
    const office = await insert('households', { name: 'Office', owner_id: user })
    const createdAt = new Date('2026-03-02T02:00:00Z')
    for (const day of ['2026-03-01', '2026-03-02']) {
      await add('reminder_days', { day, created_at: createdAt })
    }
    const days = async () => {
      const found = await db
        .connection(SCHEMA)
        .from('reminder_days')
        .orderBy(['day', 'household_id'] as never)
      return found.map((row) => [row.day, row.household_id])
    }

    await migrate('up')

    assert.deepEqual(await days(), [
      ['2026-03-01', home],
      ['2026-03-01', office],
      ['2026-03-01', null],
      ['2026-03-02', home],
      ['2026-03-02', office],
      ['2026-03-02', null],
    ])
    const again = add('reminder_days', { day: '2026-03-02', created_at: createdAt })
    await assert.rejects(() => again, /reminder_days_household_id_day_unique/)

    // One household had its reminders of the 3rd, and neither the other nor the cards
    await add('reminder_days', { household_id: office, day: '2026-03-03', created_at: createdAt })
    await rollBackFrom(DAYS)
    const before = await rows('reminder_days')
    assert.deepEqual(before.map(({ day }) => day).sort(), [
      '2026-03-01',
      '2026-03-02',
      '2026-03-03',
    ])
    assert.notProperty(before[0], 'household_id')
    await migrate('up')
    assert.lengthOf(await days(), 9)
  })

  test('goes back without the alerts about invitations, and keeps the others', async ({
    assert,
  }) => {
    await migrate('up')
    const owner = await addUser('owner@example.com')
    const guest = await addUser('guest@example.com')
    const home = await insert('households', { name: 'Home', owner_id: owner })
    await join(home, owner)
    const invitation = await insert('invitations', {
      household_id: home,
      email: 'guest@example.com',
      hash: 'a'.repeat(64),
      invited_by: owner,
      expires_at: new Date(),
    })
    const about = (kind: string, household: number | null) =>
      add('notifications', {
        kind,
        household_id: household,
        invitation_id: invitation,
        household_name: 'Home',
        person_name: 'Someone',
        person_email: 'someone@example.com',
        created_at: new Date(),
      })
    const alerts = [
      await limitAlert(owner, { household_id: home }),
      await reminder('cost_due', { household_id: home }),
      await reminder('card_due'),
    ]
    const invited = await about('invited', null)
    const accepted = await about('invite_accepted', home)
    await giveToAll([...alerts, invited, accepted], [owner, guest])

    await rollBackFrom(INVITED)

    const left = await rows('notifications')
    assert.deepEqual(
      left.map(({ id }) => id),
      alerts
    )
    for (const column of ['invitation_id', 'household_name', 'person_name', 'person_email']) {
      assert.notProperty(left[0], column)
    }
    const { saved, pushes } = await whoHas()
    const kept = alerts.flatMap((id) => [
      [id, owner],
      [id, guest],
    ])
    assert.deepEqual([saved, pushes], [kept, kept])
    assert.lengthOf(await rows('invitations'), 1)
    // With the old rules
    await assert.rejects(() => limitAlert(owner, { household_id: home, amount: null }), /amount/)
    await assert.rejects(() => limitAlert(owner), /notifications_shape_check/)
    await assert.rejects(() => reminder('invited' as 'card_due'), /notifications_shape_check/)

    await migrate('up')
    assert.lengthOf(await rows('notifications'), 3)
    await about('invited', null)
    // It goes with its invitation
    await db.connection(SCHEMA).from('invitations').where('id', invitation).delete()
    assert.lengthOf(await rows('notifications'), 3)
  })

  test('takes the address of everyone who is there for confirmed', async ({ assert }) => {
    await migrate('up')
    await rollBackFrom(VERIFIED)
    const first = await addUser('first@example.com')
    const second = await addUser('second@example.com')
    const before = await rows('users')
    assert.notProperty(before[0], 'email_verified_at')

    await migrate('up')
    const users = await rows('users')
    assert.deepEqual(
      users.map(({ id, email_verified_at: at }) => [id, at !== null]),
      [
        [first, true],
        [second, true],
      ]
    )

    // Someone who registers later is not, and may not become so by going back and forth
    const stranger = await addUser('stranger@example.com')
    const [, , row] = await rows('users')
    assert.isNull(row.email_verified_at)
    const link = {
      user_id: stranger,
      purpose: 'verify_email',
      email: 'stranger@example.com',
      hash: 'a'.repeat(64),
      expires_at: new Date(),
      created_at: new Date(),
    }
    const addLink = (fields: object) =>
      db
        .connection(SCHEMA)
        .table('email_tokens')
        .insert({ ...link, ...fields })
    await addLink({})
    await assert.rejects(() => addLink({ hash: 'b' }), /email_tokens_user_id_purpose_unique/)
    await assert.rejects(() => addLink({ user_id: first }), /email_tokens_hash_unique/)
    await assert.rejects(
      () => addLink({ hash: 'c', purpose: 'other' }),
      /email_tokens_purpose_check/
    )

    await rollBackFrom(VERIFIED)
    assert.deepEqual(await rows('users'), before)
    await migrate('up')
    assert.lengthOf(await rows('users'), 2)
    assert.lengthOf(await rows('email_tokens'), 0)
  })
  test('keeps everyone a member when people can leave, and again when it goes back', async ({
    assert,
  }) => {
    await migrate('up')
    await rollBackFrom(LEAVING)
    const [ann, ben] = [await addUser('ann@example.com'), await addUser('ben@example.com')]
    const home = await insert('households', { name: 'Home', owner_id: ann })
    await join(home, ann)
    await join(home, ben)
    const account = await insert('accounts', { name: 'Bank', type: 'bank', user_id: ben })
    const connection = db.connection(SCHEMA)
    const allow = () =>
      connection.table('account_permissions').insert({
        household_id: home,
        account_id: account,
        owner_id: ben,
        user_id: ann,
        can_view: true,
        can_spend: false,
        can_manage: false,
        created_at: new Date(),
        updated_at: new Date(),
      })
    await allow()

    await migrate('up')

    const left = async () => {
      const members = await rows('household_members')
      return members.map((member) => member.left_at)
    }
    assert.deepEqual(await left(), [null, null])
    assert.lengthOf(await rows('account_permissions'), 1)

    await connection
      .from('household_members')
      .where({ user_id: ben })
      .update({ left_at: new Date() })
    assert.lengthOf(await rows('account_permissions'), 0)
    await assert.rejects(allow, /not_former|left/)

    await rollBackFrom(LEAVING)
    await allow()
    await migrate('up')

    assert.deepEqual(await left(), [null, null])
    assert.lengthOf(await rows('account_permissions'), 1)
  })
})
