import { cardBills, type CardBill } from '#services/accounts/card_bill_service'
import { addDays, today } from '#utils/dates'
import { unpaidOccurrences } from '#services/planning/scheduled_item_service'
import type { Member } from '#services/households/member'

/**
 * What has to be paid soon, scheduled costs and card bills together, for the
 * screens. It only reads.
 */

export type UpcomingCost = {
  kind: 'cost'
  itemId: number
  name: string
  /** Paisa */
  amount: number
  /** Who it is for, or null for a household cost */
  personalFor: { id: number; name: string } | null
  dueOn: string
  /** Only the next due date of a cost can be marked as paid */
  payable: boolean
}

export type UpcomingCard = {
  kind: 'card'
  accountId: number
  name: string
  /** Two people can use the same name for a card */
  userId: number
  owner: string
  /** Paisa: what is unpaid of the bill */
  amount: number
  dueOn: string
  /** The due date that was missed, this one or an earlier one */
  overdueSince: string | null
  /** Paisa: what of "amount" is overdue */
  overdueAmount: number
  /** False while the statement day is not over, so the bill can still grow */
  final: boolean
}

export type Upcoming = UpcomingCost | UpcomingCard

/** Far enough back to have the last due date of every card */
const BILL_DAYS_BACK = 31

/**
 * Everything overdue and due within "days" days, the longest waiting first: the
 * scheduled costs of the household, and the cards whose balance the member can see.
 */
export async function upcoming(
  member: Member,
  { days, now }: { days: number; now?: Date }
): Promise<Upcoming[]> {
  const day = today(now)
  const to = addDays(day, days)

  const unpaid = await unpaidOccurrences(member, { to })
  const costs: Upcoming[] = unpaid.map(({ item, dueOn }) => ({
    kind: 'cost',
    itemId: item.id,
    name: item.name,
    amount: item.amount,
    personalFor: item.personalFor
      ? { id: item.personalFor.id, name: item.personalFor.displayName }
      : null,
    dueOn,
    payable: dueOn === item.nextDueOn,
  }))
  const bills = await cardBills(member, { from: addDays(day, -BILL_DAYS_BACK), to })

  const since = (row: Upcoming) => (row.kind === 'card' && row.overdueSince) || row.dueOn
  return [...costs, ...cardRows(bills, day)].sort(
    (a, b) => since(a).localeCompare(since(b)) || a.name.localeCompare(b.name)
  )
}

/**
 * One row for each card. A later bill includes what is unpaid of an earlier
 * one, so showing both would count it twice.
 */
function cardRows(bills: CardBill[], day: string): UpcomingCard[] {
  const unpaid = bills.filter(
    // Not from before the card was added: nobody could have paid that here
    (bill) => bill.unpaid > 0 && bill.dueOn >= today(bill.account.createdAt.toJSDate())
  )

  return [...Map.groupBy(unpaid, (bill) => bill.account.id).values()].map((ofCard) => {
    const overdue = ofCard.find((bill) => bill.dueOn < day)
    const shown = ofCard.filter((bill) => bill.statementOn < day).at(-1) ?? ofCard[0]

    return {
      kind: 'card',
      accountId: shown.account.id,
      name: shown.account.name,
      userId: shown.account.userId,
      owner: shown.account.user.displayName,
      amount: shown.unpaid,
      dueOn: shown.dueOn,
      overdueSince: overdue?.dueOn ?? null,
      overdueAmount: overdue ? Math.min(overdue.unpaid, shown.unpaid) : 0,
      final: shown.statementOn < day,
    }
  })
}
