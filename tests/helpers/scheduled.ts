import type User from '#models/user'
import type Account from '#models/account'
import type Category from '#models/category'
import db from '@adonisjs/lucid/services/db'
import { createAccount, createCategory, createPerson, giveAccess } from '#tests/helpers/ledger'
import { removePeople, memberFor } from '#tests/helpers/households'
import {
  createScheduledItem,
  type PaymentInput,
  type ScheduledItemInput,
} from '#services/planning/scheduled_item_service'

/** Due dates in tests are in 2026 and later, however late the tests run */
export const NOW = new Date('2026-03-15T06:00:00Z')

export type Home = { person: User; bank: Account; housing: Category }

export async function household(): Promise<Home> {
  const home = {
    person: await createPerson(),
    bank: await createAccount({ openingBalance: 100_000 }),
    housing: await createCategory({ name: 'Housing' }),
  }
  await giveAccess(home.bank, home.person, { spend: true })

  return home
}

/** Rent of 15,000 paisa, monthly on the 31st unless given otherwise */
export const itemInput = (
  { bank, housing }: Home,
  fields: Partial<ScheduledItemInput> = {}
): ScheduledItemInput => ({
  name: 'Rent',
  amount: 15_000,
  categoryId: housing.id,
  accountId: bank.id,
  frequency: 'monthly',
  nextDueOn: '2026-01-31',
  note: null,
  ...fields,
})

export const addItem = (home: Home, fields: Partial<ScheduledItemInput> = {}) =>
  createScheduledItem(itemInput(home, fields), memberFor(home.person), { now: NOW })

export const payment = (
  { bank }: Home,
  dueOn: string,
  fields: Partial<PaymentInput> = {}
): PaymentInput => ({
  dueOn,
  amount: 15_000,
  date: '2026-02-01',
  fromAccountId: bank.id,
  ...fields,
})

/** Removes what a test that commits has saved. No other test's rows are there. */
export async function removeAll({ person, bank, housing }: Home) {
  await db.from('reminder_days').delete()
  await db.from('notifications').delete()
  await db.from('scheduled_items').where('created_by', person.id).delete()
  await db.from('transactions').where('created_by', person.id).delete()
  await bank.delete()
  await housing.delete()
  await removePeople(person.id)
}
