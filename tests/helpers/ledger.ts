import User from '#models/user'
import Account from '#models/account'
import Category from '#models/category'

export const cardFields = {
  type: 'card',
  creditLimit: 5_000_000,
  statementDay: 1,
  dueDay: 31,
} as const

let names = 0

export const createAccount = (fields: Partial<Account> = {}) =>
  Account.create({ name: `Account ${++names}`, type: 'bank', ...fields })

export const createCategory = (fields: Partial<Category> = {}) =>
  Category.create({ name: `Category ${++names}`, kind: 'expense', ...fields })

export const createPerson = () =>
  User.create({ fullName: 'Ledger', email: `ledger${++names}@example.com`, password: 'password' })
