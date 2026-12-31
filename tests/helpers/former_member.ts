import type Account from '#models/account'
import type Category from '#models/category'
import { currentMonth, previousMonth, today } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { createScheduledItem } from '#services/planning/scheduled_item_service'
import { createOtherHousehold, createPerson, memberFor } from '#tests/helpers/households'
import { createAccount, createCategory, giveAccess } from '#tests/helpers/ledger'

/**
 * A household of three, for the tests about someone who leaves it. "ann" owns it, "ben"
 * is the one to leave, and "cat" has no rights on any account. Ann and Ben may do
 * everything with the accounts of each other.
 */

export const LAST_MONTH = previousMonth(currentMonth())

export const ALL = { view: true, spend: true, manage: true }

const on = (date = today()) => ({ date, note: null as string | null })

export const spend = (from: Account, category: Category, amount = 100, personalForId?: number) => ({
  ...on(),
  ...{ type: 'expense' as const, amount, personalForId },
  ...{ fromAccountId: from.id, categoryId: category.id },
})
export const earn = (to: Account, category: Category, amount = 100) => ({
  ...on(),
  ...{ type: 'income' as const, amount, toAccountId: to.id, categoryId: category.id },
})
export const move = (from: Account, to: Account, amount = 100) => ({
  ...on(),
  ...{ type: 'transfer' as const, amount, fromAccountId: from.id, toAccountId: to.id },
})
export const lending = (account: Account | null, person = 'Rahim') => ({
  ...on(),
  ...{ person, direction: 'lent' as const, amount: 1_000, dueOn: null },
  ...{ accountId: account?.id ?? null, predatesApp: account === null },
})
export const repaying = (account: Account, amount = 10) => ({
  ...on(),
  ...{ amount, accountId: account.id },
})
export const costing = (
  name: string,
  category: Category,
  account: Account | null,
  personalForId: number | null = null
) => ({
  ...{ name, amount: 700, categoryId: category.id, accountId: account?.id ?? null },
  ...{ personalForId, frequency: 'monthly' as const, nextDueOn: today(), note: null },
})

/** What "setSharing" takes: with these people by name, with those who manage it, or everyone */
export const sharing = (
  { to = [], managedBy = [] }: { to?: { id: number }[]; managedBy?: { id: number }[] } = {},
  everyone = false
) => ({
  everyone,
  people: [
    ...to.map(({ id }) => ({ userId: id, shared: true, manage: false })),
    ...managedBy.map(({ id }) => ({ userId: id, shared: true, manage: true })),
  ],
})
export const PRIVATE = sharing()

export type Family = Awaited<ReturnType<typeof family>>

export async function family() {
  // So that what follows is not in the household that others share by default
  await createPerson()
  const { household, owner: ann } = await createOtherHousehold('Family')
  const ben = await createPerson({ household, fullName: 'Ben' })
  const cat = await createPerson({ household, fullName: 'Cat' })
  const [asAnn, asBen, asCat] = [ann, ben, cat].map(memberFor)

  const annBank = await createAccount({ userId: ann.id, name: 'Ann bank', openingBalance: 90_000 })
  const benBank = await createAccount({ userId: ben.id, name: 'Ben bank', openingBalance: 50_000 })
  const benCash = await createAccount({ userId: ben.id, name: 'Ben cash', type: 'cash' })
  for (const account of [benBank, benCash]) await giveAccess(account, ann, ALL)
  await giveAccess(annBank, ben, ALL)
  const food = await createCategory({ householdId: household.id, name: 'Food' })
  const salary = await createCategory({ householdId: household.id, name: 'Salary', kind: 'income' })

  const paidByBen = await createEntry(spend(benBank, food, 300), asAnn)
  const lastMonth = { ...spend(benBank, food, 110), date: `${LAST_MONTH}-15` }
  const paidLastMonth = await createEntry(lastMonth, asBen)
  const forBen = await createEntry(spend(annBank, food, 200, ben.id), asAnn)
  const earned = await createEntry(earn(benBank, salary, 900), asBen)
  const toBen = await createEntry(move(annBank, benBank, 40), asAnn)
  const fromBen = await createEntry(move(benBank, annBank, 30), asBen)

  const { loan } = await createLoan(lending(annBank), asAnn)
  const repaidToBen = await addRepayment(loan.id, repaying(benBank, 60), asAnn)
  const repaidToAnn = await addRepayment(loan.id, repaying(annBank, 70), asAnn)
  const { loan: loanOfBen } = await createLoan(lending(benBank, 'Karim'), asBen)
  const { loan: oldLoan } = await createLoan(lending(null, 'Salma'), asBen)

  const rent = await createScheduledItem(costing('Rent', food, benBank), asAnn)
  const gym = await createScheduledItem(costing('Gym', food, annBank, ben.id), asAnn)
  const water = await createScheduledItem(costing('Water', food, null), asBen)

  return {
    ...{ household, ann, ben, cat, asAnn, asBen, asCat, annBank, benBank, benCash, food, salary },
    ...{ paidByBen, paidLastMonth, forBen, earned, toBen, fromBen },
    ...{ loan, repaidToBen, repaidToAnn, loanOfBen, oldLoan, rent, gym, water },
  }
}
