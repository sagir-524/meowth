import {
  knownAccountIds,
  type Rights,
  type GivenAccess,
} from '#services/access/account_access_service'
import type { Member } from '#services/members/member'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Account from '#models/account'
import { safeId, isId } from '#utils/ids'
import { isMember } from '#services/members/household_member_service'
import AccessException from '#exceptions/access_exception'
import AccountPermission from '#models/account_permission'
import { inTransaction } from '#utils/in_transaction'
import db from '@adonisjs/lucid/services/db'

/**
 * Gives the other members of a household rights on an account, and takes them away.
 *
 * Locking: "setAccess" locks the account "for update", so it waits for writes that are
 * being saved, and later ones wait for it. A right that was taken away before that lock
 * no longer counts.
 */

/**
 * Says what another member of the open household may do with an account there.
 * Only its owner can. It replaces what was given before, and nothing allowed
 * takes all of it away.
 */
export async function setAccess(
  accountId: number,
  userId: number,
  { view, spend, manage }: Rights,
  member: Member,
  { client }: { client?: TransactionClientContract } = {}
): Promise<void> {
  const { householdId } = member
  const write = async (trx: TransactionClientContract) => {
    // One of another household, or a private one, is a "row not found" error, shown as a 404
    const account = await Account.query({ client: trx })
      .where('id', safeId(accountId))
      .whereIn('id', knownAccountIds(member, trx))
      .forUpdate()
      .firstOrFail()
    if (account.userId !== member.id) {
      throw new AccessException(
        'account',
        `Only its owner can change who may use "${account.name}"`
      )
    }
    if (userId === member.id) {
      throw new AccessException('person', 'You can do everything with your own account')
    }
    // Asked again, as they may have left while this waited for the account
    if (!(await isMember(member, member.id, trx))) {
      throw new AccessException('account', 'You are no longer in this household')
    }
    if (!isId(userId) || !(await isMember(member, userId, trx))) {
      throw new AccessException('person', 'This person is not in this household')
    }

    const key = { accountId: account.id, householdId, userId }
    if (!view && !spend && !manage) {
      await AccountPermission.query({ client: trx }).where(key).delete()
      return
    }
    await AccountPermission.updateOrCreate(
      key,
      { ownerId: account.userId, canView: view, canSpend: spend, canManage: manage },
      { client: trx }
    )
  }

  await inTransaction({ client }, write)
}

/**
 * "setAccess" for several members at once, all or none. In the order of their ids,
 * so that two of these cannot block each other.
 */
export async function setAccessOfAll(
  accountId: number,
  people: GivenAccess[],
  member: Member
): Promise<void> {
  await db.transaction(async (client) => {
    for (const { userId, ...rights } of people.toSorted((a, b) => a.userId - b.userId)) {
      await setAccess(accountId, userId, rights, member, { client })
    }
  })
}
