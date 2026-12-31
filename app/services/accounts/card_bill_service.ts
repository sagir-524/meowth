import Account from '#models/account'
import { dayInMonth, monthOf, nextMonth, previousMonth } from '#utils/dates'
import { viewableAccountIds } from '#services/access/account_access_service'
import type { Member } from '#services/households/member'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/** What is to be paid on a card by one due date */
export type CardBill = {
  /** With "user" loaded */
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
    .preload('user')
    .orderByRaw('lower(name), id')
  const cards = await (whose === 'all' ? active : active.whereIn('id', viewableAccountIds(whose)))

  const bills: CardBill[] = []
  for (let month = monthOf(from); month <= monthOf(to); month = nextMonth(month)) {
    for (const account of cards) {
      // The database makes sure that cards have both days
      const dueOn = dayInMonth(month, account.dueDay!)
      if (dueOn < from || dueOn > to) continue

      const statementOn = statementBefore(dueOn, account.statementDay!)
      bills.push({ account, dueOn, statementOn, ...(await amounts(account, statementOn, client)) })
    }
  }

  // Keeps the order by name within a day
  return bills.sort((a, b) => a.dueOn.localeCompare(b.dueOn))
}

/** The latest statement date before a due date */
export function statementBefore(dueOn: string, statementDay: number): string {
  const month = monthOf(dueOn)
  const sameMonth = dayInMonth(month, statementDay)

  return sameMonth < dueOn ? sameMonth : dayInMonth(previousMonth(month), statementDay)
}

async function amounts(account: Account, statementOn: string, client?: QueryClientContract) {
  const query = Account.query({ client })
  const row = await query
    .where('id', account.id)
    .select(
      query.client.raw(
        `opening_balance
          + coalesce((select sum(amount) from transactions
              where to_account_id = accounts.id and date <= ?), 0)
          - coalesce((select sum(amount) from transactions
              where from_account_id = accounts.id and date <= ?), 0)
          as balance`,
        [statementOn, statementOn]
      ),
      query.client.raw(
        `coalesce((select sum(amount) from transactions
            where to_account_id = accounts.id and date > ?), 0) as arrived`,
        [statementOn]
      )
    )
    .firstOrFail()
  const { balance, arrived }: { balance: number; arrived: number } = row.$extras as any

  const billed = Math.max(0, -balance)
  return { billed, unpaid: Math.max(0, billed - arrived) }
}
