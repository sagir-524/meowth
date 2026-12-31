import LoanShare from '#models/loan_share'
import User from '#models/user'
import type Loan from '#models/loan'
import type Notification from '#models/notification'
import { canManageLoan, viewersOfLoan } from '#services/access/account_access_service'
import { findMemberIds, lockMembers } from '#services/households/household_member_service'
import { isId } from '#utils/ids'
import { saveSharedAlert } from '#services/loans/loan_alert_service'
import {
  checkCanManage,
  checkIsThere,
  lockLoan,
  NO_LONGER_MEMBER,
} from '#services/loans/loan_service'
import type { Member } from '#services/households/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { inTransaction } from '#utils/in_transaction'
import LoanException from '#exceptions/loan_exception'

/**
 * Who a loan is shared with. The only place that writes "loan_shares" and
 * "loans.shared_with_everyone". What a share allows is decided in "account_access_service.ts".
 *
 * A loan is shared with members by name, or with everyone, which includes whoever joins
 * later. Each member can also be let manage it. With "everyone" there are rows only for
 * those, as the others need none.
 *
 * Whoever added the loan has every right on it, and that cannot be changed. So they are
 * never among the people here, also after they have left.
 *
 * Locking: the loan "for update", the accounts of its entries, the people by id, their
 * memberships by id ("lockMembers"), and only then the shares. Someone's shares go when
 * they leave: "endMembership" locks the person and then the membership, and PostgreSQL
 * deletes the shares after that. In any other order the two would block each other. So
 * this locks everybody whose share it writes, also those who lose theirs, and whoever
 * acts.
 */

export type LoanSharing = {
  /** Also those who join later */
  everyone: boolean
  /** By id. With "everyone", only those who can manage it. */
  people: { userId: number; manage: boolean }[]
}

export type SharingInput = {
  everyone: boolean
  /** Whoever is left out loses their share. "manage" also shares it. */
  people: { userId: number; shared: boolean; manage: boolean }[]
}

const NOT_A_MEMBER = 'This person is not in this household'
const TWICE = 'Choose each person only once'

/** Who a loan is shared with. Null for whoever cannot manage it, as only those may know. */
export async function sharingOf(member: Member, loan: Loan): Promise<LoanSharing | null> {
  if (!(await canManageLoan(member, loan))) return null

  const shares = await LoanShare.query().where('loanId', loan.id).orderBy('userId')
  return {
    everyone: loan.sharedWithEveryone,
    people: shares.map(({ userId, canManage }) => ({ userId, manage: canManage })),
  }
}

/**
 * Says who a loan is shared with, in place of what was said before. Also possible for a
 * loan that cannot be changed any more because of an account of a former member. Whoever
 * manages it can take it away from themselves.
 *
 * Those who can see it now and could not before, without whoever did this, are "added".
 * "alert" tells them, or is null if there are none: hand it to "deliverAlerts" after the
 * commit. Pass "client" to make it part of a larger transaction.
 */
export async function setSharing(
  loanId: number,
  { everyone, people }: SharingInput,
  member: Member,
  { client }: { client?: TransactionClientContract } = {}
): Promise<{ added: number[]; alert: Notification | null }> {
  const write = async (trx: TransactionClientContract) => {
    const loan = await lockLoan(loanId, member, trx)
    await checkIsThere(member, loan, null, trx)
    await checkCanManage(member, loan, trx)
    await checkPeople(loan, people, trx)

    const before = await LoanShare.query({ client: trx }).where('loanId', loan.id)
    const chosen = people.map(({ userId }) => userId)
    const members = await lockMembers(
      member,
      [
        ...[member.id, ...chosen, ...before.map(({ userId }) => userId)],
        // They may all be told of it, which locks them too
        ...(everyone ? await findMemberIds(member, trx) : []),
      ],
      trx
    )
    // Asked only now, as they may have left while this waited
    if (!members.has(member.id)) throw new LoanException('loan', NO_LONGER_MEMBER)
    if (!chosen.every((userId) => members.has(userId))) {
      throw new LoanException('people', NOT_A_MEMBER)
    }

    const couldSee = await viewersOfLoan(loan, trx)
    await loan.merge({ sharedWithEveryone: everyone }).save()
    await saveShares(
      loan,
      people.filter(({ shared, manage }) => manage || (shared && !everyone)),
      trx
    )
    const canSee = await viewersOfLoan(loan, trx)
    const added = canSee.filter((id) => id !== member.id && !couldSee.includes(id))

    // In this transaction, so that the share and the news of it are saved together
    return { added, alert: await saveSharedAlert(loan, added, member, trx) }
  }

  return inTransaction({ client }, write)
}

/** Checks what needs no lock on the people. Without the last one, PostgreSQL would refuse. */
async function checkPeople(
  { createdBy }: Loan,
  people: SharingInput['people'],
  client: TransactionClientContract
) {
  const ids = people.map(({ userId }) => userId)
  if (ids.includes(createdBy)) {
    const { displayName } = await User.findOrFail(createdBy, { client })
    throw new LoanException(
      'people',
      `${displayName} can always see and manage the loan they added`
    )
  }
  if (!ids.every(isId)) throw new LoanException('people', NOT_A_MEMBER)
  if (new Set(ids).size < ids.length) throw new LoanException('people', TWICE)
}

/** Call it with the loan and the memberships of all these people locked */
async function saveShares(
  { id: loanId, householdId }: Loan,
  people: SharingInput['people'],
  client: TransactionClientContract
) {
  await LoanShare.query({ client })
    .where('loanId', loanId)
    .whereNotIn(
      'userId',
      people.map(({ userId }) => userId)
    )
    .delete()
  for (const { userId, manage } of people) {
    await LoanShare.updateOrCreate(
      { loanId, userId },
      { householdId, canManage: manage },
      { client }
    )
  }
}
