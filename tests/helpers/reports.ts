import { currentMonth, previousMonth, today } from '#utils/dates'
import { createEntry, type EntryInput } from '#services/ledger/ledger_service'
import { browser } from '#tests/helpers/browser'
import {
  cardFields,
  createAccount,
  createCategory,
  createPerson,
  loanColumns,
  insertEntry,
} from '#tests/helpers/ledger'
import { createOtherHousehold, defaultHousehold, memberFor } from '#tests/helpers/households'
import type User from '#models/user'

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
  await insertEntry({
    type: 'loan',
    amount: 50_000,
    date: today(),
    createdBy: person.id,
    fromAccountId: cash.id,
    ...(await loanColumns(person)),
  })

  return { visit, person, month, before, bank, cash, card, food, groceries, rent, salary, spend }
}

/** Opens the app as this person, in a browser of their own */
export async function signInAs(person: User) {
  const visit = browser()
  await visit('/login')
  await visit('/login', { email: person.email, password: 'password' })

  return visit
}

/**
 * Three people in one household, with another household next to it. Spent this
 * month in the household, in paisa, with who paid it:
 *
 * - Ann paid 1,000 for the household and 200 for Ben
 * - Ben paid 300 for the household and 50 for Cem
 * - Cem paid nothing
 *
 * So household costs are 1,300 and personal costs 250, 1,550 in all, and 250 was spent
 * on them. Last month Ann paid 400 for the household. The other household paid 770,
 * which must not show. Ann is signed in.
 */
export async function threePeople() {
  const { visit, person: ann } = await signedIn()
  const household = await defaultHousehold()
  const ben = await createPerson({ household, fullName: 'Ben' })
  const cem = await createPerson({ household, fullName: 'Cem' })
  const annBank = await createAccount({ name: 'Bank', userId: ann.id, openingBalance: 10_000_000 })
  const benBank = await createAccount({ name: 'Ben bank', userId: ben.id, openingBalance: 500_000 })
  const food = await createCategory({ name: 'Food' })

  const month = currentMonth()
  const before = previousMonth(month)
  const spend = (by: User, from: number, amount: number, extra: Partial<EntryInput> = {}) =>
    createEntry(
      {
        type: 'expense',
        date: today(),
        note: null,
        fromAccountId: from,
        categoryId: food.id,
        amount,
        ...extra,
      } as EntryInput,
      memberFor(by)
    )

  await spend(ann, annBank.id, 100_000)
  await spend(ann, annBank.id, 20_000, { personalForId: ben.id })
  await spend(ben, benBank.id, 30_000)
  await spend(ben, benBank.id, 5_000, { personalForId: cem.id })
  await spend(ann, annBank.id, 40_000, { date: `${before}-15` })

  const { household: elsewhere, owner: club } = await createOtherHousehold('Club')
  const clubBank = await createAccount({
    name: 'Club bank',
    userId: club.id,
    openingBalance: 9_000_000,
  })
  const clubFood = await createCategory({ name: 'Club food', householdId: elsewhere.id })
  await createEntry(
    {
      type: 'expense',
      date: today(),
      note: null,
      fromAccountId: clubBank.id,
      categoryId: clubFood.id,
      amount: 77_000,
    },
    memberFor(club)
  )

  return { visit, ann, ben, cem, month, before, food, annBank, benBank }
}
