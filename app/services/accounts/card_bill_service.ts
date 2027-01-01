import Account from '#models/account'
import db from '@adonisjs/lucid/services/db'
import { errors as lucidErrors } from '@adonisjs/lucid'
import { dayInMonth, monthOf, nextMonth, previousMonth } from '#utils/dates'
import { viewableAccountIds } from '#services/access/account_access_service'
import type { Member } from '#services/members/member'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/** What is to be paid on a card by one due date */
export type CardBill = {
  account: Account
  dueOn: string
  /**
   * The last day the bill covers. If it is today or later, the bill is not
   * final and can still grow.
   */
  statementOn: string
  /** Paisa owed at the end of that day, zero or more */
  billed: number
  /** The bill minus all money that arrived on the card since, zero or more */
  unpaid: number
}

/**
 * The bills of active cards that are due in a period, both days included, the
 * oldest first. Paid ones are included, with nothing unpaid.
 *
 * What was bought after the statement is part of the next bill. So a card can
 * have debt while its bill is paid.
 *
 * Screens give the member, for the cards whose balance they can see in the open
 * household. The worker's reminders are about "all".
 */
export async function cardBills(
  whose: Member | 'all',
  { from, to }: { from: string; to: string },
  { client }: { client?: QueryClientContract } = {}
): Promise<CardBill[]> {
  const active = Account.query({ client })
    .where('type', 'card')
    .whereNull('archivedAt')
    .orderByRaw('lower(name), id')
  const cards = await (whose === 'all' ? active : active.whereIn('id', viewableAccountIds(whose)))

  const due: Pick<CardBill, 'account' | 'dueOn' | 'statementOn'>[] = []
  for (let month = monthOf(from); month <= monthOf(to); month = nextMonth(month)) {
    for (const account of cards) {
      // The database makes sure that cards have both days
      const dueOn = dayInMonth(month, account.dueDay!)
      if (dueOn < from || dueOn > to) continue

      due.push({ account, dueOn, statementOn: statementBefore(dueOn, account.statementDay!) })
    }
  }

  const amounts = await amountsOf(due, client ?? db.connection())
  const bills = due.map((bill, index) => ({ ...bill, ...amounts[index] }))

  // Keeps the order by name within a day
  return bills.sort((a, b) => a.dueOn.localeCompare(b.dueOn))
}

/** The latest statement date before a due date */
export function statementBefore(dueOn: string, statementDay: number): string {
  const month = monthOf(dueOn)
  const sameMonth = dayInMonth(month, statementDay)

  return sameMonth < dueOn ? sameMonth : dayInMonth(previousMonth(month), statementDay)
}

/** What is billed and unpaid of each of these, in their order, in one query for all */
async function amountsOf(
  bills: Pick<CardBill, 'account' | 'statementOn'>[],
  client: QueryClientContract
): Promise<Pick<CardBill, 'billed' | 'unpaid'>[]> {
  if (bills.length === 0) return []
  const { rows }: { rows: { balance: number; arrived: number }[] } = await client.rawQuery(
    `select
        opening_balance
          + coalesce((select sum(amount) from transactions
              where to_account_id = accounts.id and date <= bill.statement_on), 0)
          - coalesce((select sum(amount) from transactions
              where from_account_id = accounts.id and date <= bill.statement_on), 0)
          as balance,
        coalesce((select sum(amount) from transactions
          where to_account_id = accounts.id and date > bill.statement_on), 0) as arrived
      from unnest(?::int[], ?::date[]) with ordinality as bill (account_id, statement_on, place)
      join accounts on accounts.id = bill.account_id
      order by bill.place`,
    [bills.map(({ account }) => account.id), bills.map(({ statementOn }) => statementOn)]
  )
  // An account that was deleted since would move the others to the wrong bill
  if (rows.length !== bills.length) throw new lucidErrors.E_ROW_NOT_FOUND()

  return rows.map(({ balance, arrived }) => {
    const billed = Math.max(0, -balance)
    return { billed, unpaid: Math.max(0, billed - arrived) }
  })
}
