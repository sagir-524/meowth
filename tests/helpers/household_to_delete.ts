import type Account from '#models/account'
import type User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import { archiveAccount, ownTotals } from '#services/accounts/account_service'
import { findBalance } from '#services/accounts/balance_service'
import { createEntry } from '#services/ledger/ledger_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { earn, family, lending, move, repaying, spend } from '#tests/helpers/former_member'
import { createOtherHousehold, enter, leave } from '#tests/helpers/households'
import { memberIn } from '#tests/helpers/invitations'
import { cardFields, createAccount, createCategory, giveAccess } from '#tests/helpers/ledger'

/**
 * The family of "former_member.ts" with every kind of money between the three, which
 * Ben and Cat have left. Ann is alone in it. All three are also in the "office", where
 * they use some of the same accounts.
 */
export async function leftFamily() {
  const home = await family()
  const { ann, ben, cat, asAnn, asBen, asCat, household, annBank, benBank, benCash } = home
  const { food, salary } = home

  const account = (person: User, name: string, fields: Partial<Account> = {}) =>
    createAccount({ userId: person.id, name, ...fields })
  const annCard = await account(ann, 'Ann card', { ...cardFields, openingBalance: -1_500 })
  const annCash = await account(ann, 'Ann cash', { type: 'cash', openingBalance: 2_000 })
  const annSpare = await account(ann, 'Ann spare', { openingBalance: 77 })
  const catWallet = await account(cat, 'Cat wallet', { type: 'wallet' })
  const catCard = await account(cat, 'Cat card', { ...cardFields, openingBalance: -400 })
  const catOld = await account(cat, 'Cat old')
  for (const theirs of [annCard, annCash]) {
    await giveAccess(theirs, ben, { view: true, spend: true, manage: true })
  }

  // Between former members, both ways, and with whoever stays
  await createEntry(move(benCash, catWallet, 510), asBen)
  await createEntry(move(catWallet, benBank, 25), asCat)
  await createEntry(move(annCash, catCard, 130), asAnn)
  await createEntry(move(catCard, annCard, 45), asCat)
  await createEntry(move(annCash, annCard, 60), asAnn)
  await createEntry(spend(catCard, food, 999), asCat)
  await createEntry(spend(annCard, food, 321), asBen)
  await createEntry(earn(catWallet, salary, 70), asCat)
  const { loan: borrowed } = await createLoan(
    { ...lending(catWallet, 'Karim'), direction: 'borrowed', amount: 800 },
    asCat
  )
  await addRepayment(borrowed.id, repaying(catWallet, 300), asCat)
  // Empty, so that it can be archived, but not without its entries
  await createEntry(move(catWallet, catOld, 90), asCat)
  await createEntry(spend(catOld, food, 90), asCat)
  await createEntry(move(catWallet, catOld, 15), asCat)
  await createEntry(move(catOld, annBank, 15), asCat)

  const { household: office, owner: boss } = await createOtherHousehold('Office')
  const rent = await createCategory({ householdId: office.id, name: 'Office rent' })
  for (const person of [ann, ben, cat]) await enter(person, office)
  await createEntry(spend(benBank, rent, 640), memberIn(ben, office))
  await createEntry(move(catWallet, benCash, 35), memberIn(cat, office))
  await createEntry(spend(annBank, rent, 11), memberIn(ann, office))
  await createEntry(spend(catOld, rent, 5), memberIn(cat, office))
  await createEntry(move(catWallet, catOld, 5), memberIn(cat, office))
  await archiveAccount(catOld.id, asCat)

  await leave(asBen)
  await leave(asCat)
  await ann.merge({ currentHouseholdId: household.id }).save()

  return {
    ...home,
    ...{ office, boss, rent, annCard, annCash, annSpare, catWallet, catCard, catOld },
    ofFormer: [benBank, benCash, catWallet, catCard, catOld],
    ofAnn: [annBank, annCard, annCash, annSpare],
  }
}

export type LeftFamily = Awaited<ReturnType<typeof leftFamily>>

/** By the only function that knows a balance, for comparing before and after */
export async function balancesOf(accounts: Account[]) {
  const balances = []
  for (const { id, name } of accounts) balances.push([name, (await findBalance(id))!.balance])
  return Object.fromEntries(balances) as Record<string, number>
}

export const totalsOf = async (people: User[]) => Promise.all(people.map((one) => ownTotals(one)))

/** Every row of every table, for finding what changed */
export async function everyRow() {
  const { rows } = await db.rawQuery<{ rows: { name: string }[] }>(
    `select table_name as name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`
  )
  const all: Record<string, Record<string, unknown>[]> = {}
  for (const { name } of rows) {
    const found = await db.rawQuery(`select to_jsonb(t) as row from ${name} t order by t::text`)
    all[name] = found.rows.map(({ row }: { row: Record<string, unknown> }) => row)
  }
  return all
}
