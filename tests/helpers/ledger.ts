import User from '#models/user'
import Account from '#models/account'
import Loan from '#models/loan'
import Category from '#models/category'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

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

export const createCategory = (fields: Partial<Category> = {}) =>
  Category.create({ name: `Category ${++names}`, kind: 'expense', ...fields })

export const createPerson = () =>
  User.create({ fullName: 'Ledger', email: `ledger${++names}@example.com`, password: 'password' })

/**
 * What a bare "loan" entry needs besides its account, for tests that write one
 * without the loan service: a loan of its own, which it repays
 */
export async function loanColumns(
  { id }: { id: number },
  { client }: { client?: TransactionClientContract } = {}
) {
  const loan = await Loan.create(
    {
      person: 'Borrower',
      direction: 'lent',
      amount: 1_000_000_000,
      date: '2000-01-01',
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
