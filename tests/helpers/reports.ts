import { currentMonth, previousMonth, today } from '#services/dates'
import { createEntry, type EntryInput } from '#services/ledger'
import Transaction from '#models/transaction'
import { browser } from '#tests/helpers/browser'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  loanColumns,
} from '#tests/helpers/ledger'
import { memberFor } from '#tests/helpers/households'

export async function signedIn() {
  const person = await createPerson()
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return { visit, person }
}

/**
 * Two months of a household, small enough to add up by hand. In paisa:
 *
 * This month: 80,00,000 earned. Spent 1,00,000 on Food itself, 2,50,000 on
 * Groceries (with the card) and 15,00,000 on Rent: 18,50,000 in all. Also
 * 2,00,000 to pay the card, 3,00,000 withdrawn and 50,000 lent, which are
 * neither income nor spending.
 *
 * Last month: 70,00,000 earned and 4,00,000 spent on Groceries.
 *
 * So the bank holds 2,30,00,000, cash 2,50,000, and 50,000 is owed on the card.
 */
export async function twoMonths() {
  const { visit, person } = await signedIn()
  const bank = await createAccount({ name: 'Bank', openingBalance: 10_000_000 })
  const cash = await createAccount({ name: 'Cash', type: 'cash', openingBalance: 500_000 })
  const card = await createAccount({ name: 'Card', ...cardFields })
  const food = await createCategory({ name: 'Food' })
  const groceries = await createCategory({ name: 'Groceries', parentId: food.id })
  const rent = await createCategory({ name: 'Rent' })
  const salary = await createCategory({ name: 'Salary', kind: 'income' })

  const month = currentMonth()
  const before = previousMonth(month)

  const add = (entry: Partial<EntryInput>, date = today()) =>
    createEntry({ date, note: null, ...entry } as EntryInput, memberFor(person))
  const spend = (from: number, category: number, amount: number, date?: string) =>
    add({ type: 'expense', fromAccountId: from, categoryId: category, amount }, date)
  const earn = (amount: number, date?: string) =>
    add({ type: 'income', toAccountId: bank.id, categoryId: salary.id, amount }, date)
  const move = (from: number, to: number, amount: number) =>
    add({ type: 'transfer', fromAccountId: from, toAccountId: to, amount })

  await earn(7_000_000, `${before}-15`)
  await spend(cash.id, groceries.id, 400_000, `${before}-15`)
  await earn(8_000_000)
  await spend(cash.id, food.id, 100_000)
  await spend(card.id, groceries.id, 250_000)
  await spend(bank.id, rent.id, 1_500_000)
  await move(bank.id, card.id, 200_000)
  await move(bank.id, cash.id, 300_000)
  await Transaction.create({
    type: 'loan',
    amount: 50_000,
    date: today(),
    createdBy: person.id,
    fromAccountId: cash.id,
    ...(await loanColumns(person)),
  })

  return { visit, person, month, before, bank, cash, card, food, groceries, rent, salary, spend }
}
