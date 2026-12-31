import type User from '#models/user'
import Attachment from '#models/attachment'
import Household from '#models/household'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { categoryTotals, contributions, monthSeries } from '#services/ledger/report_service'
import { currentMonth } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { createLoan } from '#services/loans/loan_service'
import { earn, family, LAST_MONTH, lending, move, spend } from '#tests/helpers/former_member'
import { createOtherHousehold, enter, leave } from '#tests/helpers/households'
import { memberIn } from '#tests/helpers/invitations'
import { createAccount, createCategory } from '#tests/helpers/ledger'
import type { Member } from '#services/households/member'

/**
 * The family of "former_member.ts", with Ben about to delete his login. Besides it, he
 * is alone in "Alone", a member of "Office", and has left "Past", where Cat still is.
 * Each has something that only he can see, and something that others see too.
 */
export async function benEverywhere() {
  const home = await family()
  const { ben, cat, asBen, asCat, benBank, benCash, salary } = home
  const catWallet = await createAccount({ userId: cat.id, name: 'Cat wallet', type: 'wallet' })

  const hidden = await createEntry(move(benBank, benCash, 500), asBen)
  await createEntry(earn(benCash, salary, 45), asBen)
  const toCat = await createEntry(move(benCash, catWallet, 15), asBen)

  const alone = await Household.create({ name: 'Alone', ownerId: ben.id })
  const { household: office, owner: boss } = await createOtherHousehold('Office')
  const { household: past, owner: host } = await createOtherHousehold('Past')
  for (const household of [alone, office, past]) await enter(ben, household)
  await enter(cat, past)
  const [asLonely, asWorker, asPast] = [alone, office, past].map((one) => memberIn(ben, one))
  const category = ({ id }: Household, name: string) => createCategory({ householdId: id, name })

  const aloneFood = await category(alone, 'Alone food')
  const lonely = await createEntry(spend(benBank, aloneFood, 80), asLonely)
  await createEntry(move(benBank, benCash, 7), asLonely)
  const rent = await category(office, 'Office rent')
  const worked = await createEntry(spend(benBank, rent, 640), asWorker)
  const atWork = await createEntry(move(benCash, benBank, 3), asWorker)
  const pastFood = await category(past, 'Past food')
  const eaten = await createEntry(spend(benBank, pastFood, 11), asPast)
  const before = await createEntry(move(benBank, benCash, 21), asPast)
  const toCatBefore = await createEntry(move(benCash, catWallet, 2), asPast)
  await giveFile(before.id, ben, `before-leaving-${before.id}`)
  const { loan: oldFriend } = await createLoan(lending(benCash, 'Jamal'), asPast)
  await leave(asPast)
  await ben.merge({ currentHouseholdId: home.household.id }).save()

  return {
    ...{ ...home, catWallet, alone, office, boss, past, host, asLonely, asWorker, asPast },
    ...{ hidden, toCat, lonely, worked, atWork, eaten, before, toCatBefore, oldFriend },
    /** What everybody else has, with the household to look at it from */
    others: [
      home.asAnn,
      asCat,
      { id: cat.id, householdId: past.id },
      memberIn(boss, office),
      memberIn(host, past),
    ],
  }
}

/** Every figure of a household that this member can see, by id and without names */
export async function figuresOf(member: Member) {
  const figures = []
  for (const month of [LAST_MONTH, currentMonth()]) {
    const { members, totals } = await contributions(member, month)
    figures.push({
      series: await monthSeries(member, month, 3),
      expenses: await categoryTotals(member, month, 'expense'),
      income: await categoryTotals(member, month, 'income'),
      totals,
      whoPaid: members
        .map(({ person, ...sums }) => ({ id: person.id, former: person.former, ...sums }))
        .sort((one, other) => one.id - other.id),
    })
  }
  return figures
}

/** A row for a file, whose place in the store is empty */
export const giveFile = (transactionId: number, { id }: User, storagePath: string) =>
  Attachment.create({
    ...{ transactionId, originalName: 'a.pdf', mimeType: 'application/pdf', size: 1 },
    ...{ storagePath, uploadedBy: id, createdAt: DateTime.now() },
  })

/**
 * Where a text is in the database, as "table.column", in any capitals. It reads the
 * columns from PostgreSQL, so one that is added later is searched too.
 */
export async function placesOf(text: string): Promise<string[]> {
  const { rows } = await db.rawQuery<{ rows: { table: string; column: string }[] }>(
    `select c.table_name as "table", c.column_name as "column" from information_schema.columns c
      join information_schema.tables t using (table_schema, table_name)
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE' order by 1, 2`
  )
  const places: string[] = []
  for (const { table, column } of rows) {
    const found = await db.rawQuery(
      `select 1 from "${table}" where strpos(lower("${column}"::text), lower(?)) > 0 limit 1`,
      [text]
    )
    if (found.rows.length > 0) places.push(`${table}.${column}`)
  }
  return places
}
