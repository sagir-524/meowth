import type Household from '#models/household'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { onlyVisibleEntries } from '#services/account_access'
import { withoutWaiting } from '#services/after_answer'
import { countVisibleFiles, removeFiles, storagePathsOf } from '#services/attachments'
import { keepBalancesOfFormer, ownBalancesWithout } from '#services/balances'
import { findMemberIds, membersOf } from '#services/household_members'
import { HouseholdError, lockHousehold, type HouseholdRef, type Member } from '#services/households'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Deleting a household with everything in it. "deleteHousehold" decides who may, and
 * "eraseHousehold" does it, for whatever else deletes one.
 *
 * Only an owner who is alone in it can. Their own balances change by it, which they are
 * told before ("beforeDeleting"). Those of former members do not: what the entries did
 * to their accounts is added to the opening balances ("keepBalancesOfFormer").
 *
 * Locking: the household first, as for whatever ends a membership, so nobody joins
 * meanwhile. Then everything in the order of a write: the entries, the scheduled
 * costs, the loans, the accounts, the categories, the owner, and their membership last.
 * No new entry can be saved without that one. So whatever was before it is counted, and
 * whatever comes after finds nothing.
 */

const NOT_OWNER = 'Only the owner of this household can delete it'
const HAS_MEMBERS =
  'There are other members in this household. Remove them first, or pass it on to one of them'
const WRONG_NAME = 'This is not the name of the household'

/** PostgreSQL stopped this one of two that waited for each other */
const DEADLOCK = '40P01'
const ATTEMPTS = 3

/**
 * Deletes the household for its owner, who has typed its name. Null if it was deleted
 * just before, as with a second press.
 */
export async function deleteHousehold(
  typedName: string,
  member: Member
): Promise<Household | null> {
  const attempt = () =>
    db.transaction(async (client) => {
      const household = await lockHousehold(member, client)
      if (household.ownerId !== member.id) throw new HouseholdError('household', NOT_OWNER)
      const members = await findMemberIds(member, client)
      if (members.length > 1) throw new HouseholdError('household', HAS_MEMBERS)
      if (plain(typedName) !== plain(household.name)) throw new HouseholdError('name', WRONG_NAME)

      return { household, storagePaths: await eraseHousehold(household, client) }
    })

  try {
    const { household, storagePaths } = await retryDeadlocks(attempt)
    removeFilesLater(storagePaths)
    return household
  } catch (error) {
    if (error instanceof HouseholdError && (await isGone(member))) return null
    throw error
  }
}

/**
 * Deletes a household without asking who may. Returns the files that its entries had:
 * hand them to "removeFilesLater" once the transaction is committed.
 *
 * The caller holds it with "lockHousehold", and has seen under that lock that its owner
 * is the only member. It must not hold an entry, an account, a person or a membership,
 * and runs its whole transaction in "retryDeadlocks".
 */
export async function eraseHousehold(
  household: Household,
  client: TransactionClientContract
): Promise<string[]> {
  await lockEverything(household, client)
  return eraseLocked(household, client)
}

/**
 * The second half of "eraseHousehold", for whoever has taken the locks of
 * "lockEverything" already, for several households at once (deleting_login.ts).
 */
export async function eraseLocked(
  { id: householdId }: Household,
  client: TransactionClientContract
): Promise<string[]> {
  const storagePaths = await storagePathsOf({ householdId }, client)
  await keepBalancesOfFormer({ householdId }, client)

  // The database refuses to lose what an entry refers to, so these go in this order.
  // Payments go with the scheduled costs, and files and limit checks with the entries
  for (const table of ['scheduled_items', 'transactions', 'loans']) {
    await client.from(table).where('household_id', householdId).delete()
  }
  // And with the household its members, rights, invitations, categories with their
  // limits, notifications with their pushes, and days of reminders. PostgreSQL also
  // closes it for whoever has it open
  await client.from('households').where('id', householdId).delete()

  return storagePaths
}

/**
 * Nobody waits for this, as there can be hundreds of files. What cannot be removed is
 * logged, and "attachments:orphans" finds it.
 */
export function removeFilesLater(storagePaths: string[]): void {
  if (storagePaths.length === 0) return
  withoutWaiting(() => removeFiles(storagePaths), 'Could not remove the files of what was deleted')
}

export type BeforeDeleting = {
  /** Accounts of the owner whose balance changes, archived ones too, by name */
  accounts: {
    id: number
    name: string
    type: string
    archived: boolean
    /** Paisa. Negative is a debt on a card. */
    balance: number
    balanceAfter: number
  }[]
  /**
   * How many go of those that they can see. There can be more, of former members, and
   * nothing may say how many. So the screen says that everything else goes too.
   */
  entries: number
  files: number
}

/**
 * What the owner should know before they delete the household. Null for anyone who
 * cannot delete it now. Nothing in it is about the accounts of former members.
 */
export async function beforeDeleting(member: Member): Promise<BeforeDeleting | null> {
  const { householdId } = member
  const own = await db.from('households').where({ id: householdId, owner_id: member.id }).first()
  const members = await membersOf(member)
  if (!own || members.length > 1) return null

  const accounts = await ownBalancesWithout(member)
  const [{ total }] = await onlyVisibleEntries(db.from('transactions'), member).count('* as total')

  return {
    accounts: accounts.map(({ account, balance, without }) => ({
      id: account.id,
      name: account.name,
      type: account.type,
      archived: account.archivedAt !== null,
      balance,
      balanceAfter: without,
    })),
    entries: total,
    files: await countVisibleFiles(member),
  }
}

/**
 * Waits for every write that is being saved, and makes later ones wait. An entry can
 * still be saved until the last lock, and is deleted with the others. It cannot be on an
 * account of a former member, as nobody can record one there.
 */
async function lockEverything({ id, ownerId }: Household, client: TransactionClientContract) {
  for (const table of ['transactions', 'scheduled_items', 'loans']) {
    await client.rawQuery(`select id from ${table} where household_id = ? order by id for update`, [
      id,
    ])
  }
  // The owner's too, or a cash count could go on while the entries are deleted
  await client.rawQuery(
    `select id from accounts where id in (
        select from_account_id from transactions where household_id = ?
        union select to_account_id from transactions where household_id = ?
      ) order by id for update`,
    [id, id]
  )
  await client.rawQuery('select id from categories where household_id = ? order by id for update', [
    id,
  ])
  // Not "for update", see "leaving.ts"
  await client.rawQuery('select id from users where id = ? for no key update', [ownerId])
  await client.rawQuery(
    'select id from household_members where household_id = ? and user_id = ? for update',
    [id, ownerId]
  )
}

/**
 * The locks above are in the order of a write. But some single statements lock many
 * rows of a table in no order, such as marking all notifications as read or removing
 * old limit checks, and an entry saved during those locks can be changed at once. If
 * this meets one of those, it is done again from the start.
 */
export async function retryDeadlocks<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if ((error as { code?: string }).code !== DEADLOCK || attempt === ATTEMPTS) throw error
      logger.warn({ attempt }, 'A deletion met a deadlock. Trying again')
    }
  }
}

async function isGone({ householdId }: HouseholdRef): Promise<boolean> {
  return (await db.from('households').where('id', householdId).first()) === null
}

/**
 * A name as people see it. A browser shows several spaces as one, phones begin with a
 * capital, and keyboards write some Bangla letters in two ways. None of that is a
 * reason to refuse someone who has typed the name.
 */
function plain(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
}
