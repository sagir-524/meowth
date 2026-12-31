import User from '#models/user'
import Account from '#models/account'
import Loan from '#models/loan'
import Category from '#models/category'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import type { Rights } from '#services/access/account_access_service'
import { setAccess } from '#services/access/account_sharing_service'
import { createPerson, defaultHousehold } from '#tests/helpers/households'
import type { Member } from '#services/households/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

export { createPerson }

export const cardFields = {
  type: 'card',
  creditLimit: 5_000_000,
  statementDay: 1,
  dueDay: 31,
} as const

let names = 0

/** Without a userId it belongs to the first person, who is created if needed */
export async function createAccount(fields: Partial<Account> = {}) {
  let { userId } = fields
  if (!userId) {
    const person = (await User.query().orderBy('id').first()) ?? (await createPerson())
    userId = person.id
  }

  return Account.create({ name: `Account ${++names}`, type: 'bank', ...fields, userId })
}

/**
 * Lets someone use another member's account, as its owner does in the app: in the
 * household they have open, or in that of the member given. Only what is named is
 * given. Does nothing for one's own.
 */
export async function giveAccess(
  { id, userId }: Account,
  person: User | Member,
  rights: Partial<Rights>
): Promise<void> {
  if (userId === person.id) return
  const householdId = 'householdId' in person ? person.householdId : person.currentHouseholdId!

  await setAccess(
    id,
    person.id,
    { view: false, spend: false, manage: false, ...rights },
    { id: userId, householdId }
  )
}

/** In the default household unless told otherwise */
export async function createCategory(fields: Partial<Category> = {}) {
  let { householdId } = fields
  if (!householdId) ({ id: householdId } = await defaultHousehold())

  return Category.create({ name: `Category ${++names}`, kind: 'expense', ...fields, householdId })
}

type Rows = { client?: TransactionClientContract }

/**
 * Writes an entry without the ledger's checks, for tests of the database or of
 * what only reads. Fills in the household its creator has open and the owners of
 * its accounts, unless they are given.
 */
export async function insertEntry(fields: Partial<Transaction>, { client }: Rows = {}) {
  const ownerOf = async (id?: number | null) => {
    const account = id ? await Account.find(id, { client }) : null
    return account?.userId ?? null
  }
  const creator = await User.findOrFail(fields.createdBy, { client })

  return Transaction.create(
    {
      householdId: creator.currentHouseholdId!,
      fromOwnerId: await ownerOf(fields.fromAccountId),
      toOwnerId: await ownerOf(fields.toAccountId),
      ...fields,
    },
    { client }
  )
}

/**
 * What a bare "loan" entry needs besides its account, for tests that write one
 * without the loan service: a loan of its own, which it repays
 */
export async function loanColumns({ id }: { id: number }, { client }: Rows = {}) {
  const { currentHouseholdId } = await User.findOrFail(id, { client })
  const loan = await Loan.create(
    {
      person: 'Borrower',
      direction: 'lent',
      amount: 1_000_000_000,
      date: '2000-01-01',
      householdId: currentHouseholdId!,
      createdBy: id,
    },
    { client }
  )

  return { loanId: loan.id, loanPart: 'repayment' as const }
}

/** Waits until this many sessions of this database wait for a lock */
export async function waitForLocks(sessions: number) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const { rows } = await db.rawQuery(
      `select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`
    )
    if (rows.length >= sessions) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Expected ${sessions} sessions to wait for a lock`)
}

/** Waits until a query that names this table waits for a lock */
export async function waitForLockOn(table: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const { rows } = await db.rawQuery(
      `select 1 from pg_stat_activity where datname = current_database()
        and wait_event_type = 'Lock' and query like ?`,
      [`%"${table}"%`]
    )
    if (rows.length > 0) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Expected a query on "${table}" to wait for a lock`)
}
