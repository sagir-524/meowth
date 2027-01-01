import User from '#models/user'
import type Household from '#models/household'
import { DateTime } from 'luxon'
import { errors as authErrors } from '@adonisjs/auth'
import db from '@adonisjs/lucid/services/db'
import { onlyEntriesGoingWith, onlyLoansGoingWith } from '#services/access/departure_service'
import { onlyVisibleEntries, onlyVisibleLoans } from '#services/access/visibility_service'
import { storagePathsOfEntries } from '#services/attachments/attachment_service'
import { retryDeadlocks } from '#utils/deadlocks'
import {
  beforeDeleting,
  eraseLocked,
  removeFilesLater,
} from '#services/households/household_deletion_service'
import { findMemberIds } from '#services/members/household_member_service'
import { householdsOf, lockHousehold } from '#services/households/household_service'
import { DELETED_NAME, forgetAnswered } from '#services/households/invitation_service'
import {
  beforeLeaving,
  endMembership,
  type BeforeLeaving,
} from '#services/households/leaving_service'
import { throttleLogin } from '#services/auth/login_throttle_service'
import { queueRemoval, startRemovals } from '#services/mail/onesignal_removal_service'
import { endSessions } from '#services/auth/user_account_service'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import HouseholdException from '#exceptions/household_exception'
import PasswordException from '#exceptions/password_exception'

/**
 * Deleting one's own login. The rules are in docs/PLAN.md, "When someone deletes their
 * login". Everything in the database is one transaction, over all their households:
 *
 * 1. The households where they are alone are deleted ("eraseLocked").
 * 2. They leave the others ("endMembership").
 * 3. What only they could see there goes, also in households they had left before
 *    ("onlyEntriesGoingWith"). No account of anybody else is in it, but of people whose
 *    login is gone too, so no balance changes that somebody still has. Nobody who stays
 *    could see it, so no list or report changes either.
 * 4. Everything that is only theirs goes: sign-ins, links, devices, the savings target,
 *    notifications. The invitations that they answered lose their address.
 * 5. Their row stays without anything about them, for old entries to name. PostgreSQL
 *    then refuses every change of it, and new rows of theirs ("users_not_deleted").
 *
 * Locking: the order of the guides, but each kind of row for all households at once, by
 * id: the households, entries, scheduled costs, loans, accounts, categories, the person,
 * and their memberships last. One household after the other would lock the entries of the
 * second while holding the accounts of the first. All their households are locked, the
 * ones they left too, so in none of them somebody comes, goes or becomes the owner.
 *
 * What was added until the last lock is found by looking again after it. Then all locks
 * are let go, and it starts again: taking one more at the end would be out of order.
 */

/** Accounts keep their row, as entries of others refer to it. It says nothing any more */
const DELETED_ACCOUNT = 'Account'

/** No hash looks like this, so no password fits it */
const NO_PASSWORD = '!'

const WRONG_PASSWORD = 'This is not your password'
const PASSWORD_CHANGED = 'Your password has just been changed. Sign in again and try once more'

/** The households of one attempt, all of them locked */
type Plan = {
  /** They are alone in these */
  goes: Household[]
  /** Others stay in these */
  leaves: Household[]
  /** "leaves", and those they had left before */
  staying: number[]
}

/**
 * Deletes the login of this person, for whoever gives their password. A wrong one counts
 * like a failed sign-in, and "E_TOO_MANY_REQUESTS" is thrown at the limit. Throws a
 * "PasswordException", or a "HouseholdException" if they own a household with others in it.
 *
 * False if it was deleted just before, as with a second press.
 */
export async function deleteLogin(user: User, password: string, ip: string): Promise<boolean> {
  await checkPassword(user, password, ip)

  const deleted = await retryDeadlocks(async () => {
    for (;;) {
      const attempt = await db.transaction()
      try {
        const outcome = await tryToDelete(user, attempt)
        if (outcome !== 'again') {
          await attempt.commit()
          return outcome
        }
        await attempt.rollback()
      } catch (error) {
        if (!attempt.isCompleted) await attempt.rollback()
        throw error
      }
    }
  })
  // The other request does this too, but this one's person is just as gone
  await endSessions(user)
  if (!deleted) return false

  removeFilesLater(deleted.storagePaths)
  startRemovals()
  return true
}

export type BeforeDeletingLogin = {
  /** The households that go with everything in them, as they are alone there */
  deletes: { id: number; name: string; entries: number; files: number }[]
  /** Those they leave. "entries" go with them, as only they can see them */
  leaves: ({ id: number; name: string; entries: number } & BeforeLeaving)[]
  /** Those they have to pass on first, or remove the others from. Not empty: they cannot */
  blockedBy: { id: number; name: string }[]
}

/**
 * What someone should know before they delete their login. For themselves only. The
 * counts are of what they can see, as for deleting a household: a total would tell how
 * many hidden entries there are. In households they have left, more can go that only they
 * had, which is said without a number.
 */
export async function beforeDeletingLogin({ id }: Pick<User, 'id'>): Promise<BeforeDeletingLogin> {
  const plan: BeforeDeletingLogin = { deletes: [], leaves: [], blockedBy: [] }

  for (const household of await householdsOf({ id })) {
    const { id: householdId, name, ownerId } = household
    const member = { id, householdId }
    const alone = await beforeDeleting(member, { household })
    if (alone) {
      const { entries, files } = alone
      plan.deletes.push({ id: householdId, name, entries, files })
    } else if (ownerId === id) {
      plan.blockedBy.push({ id: householdId, name })
    } else {
      // A loan that they can see comes with all its entries, also those not in their list
      const [{ total }] = await onlyEntriesGoingWith(db.from('transactions'), { id }, [householdId])
        .where((seen) =>
          seen
            .whereIn(
              'transactions.id',
              onlyVisibleEntries(db.from('transactions'), member).select('transactions.id')
            )
            .orWhereIn(
              'transactions.loan_id',
              onlyVisibleLoans(db.from('loans'), member).select('loans.id')
            )
        )
        .count('* as total')
      plan.leaves.push({ id: householdId, name, entries: total, ...(await beforeLeaving(member)) })
    }
  }

  return plan
}

/** Counted as a failed sign-in for their address, so this is no second way to guess */
async function checkPassword(user: User, password: string, ip: string) {
  try {
    await throttleLogin(user.email, ip, async () => {
      if (!(await user.verifyPassword(password))) {
        throw new authErrors.E_INVALID_CREDENTIALS('Invalid user credentials')
      }
    })
  } catch (error) {
    if (!(error instanceof authErrors.E_INVALID_CREDENTIALS)) throw error
    throw new PasswordException(WRONG_PASSWORD)
  }
}

/**
 * One attempt. Null if they are deleted already, and "again" if something was added while
 * this took its locks. Nothing is changed in either case.
 */
async function tryToDelete(
  { id, password }: User,
  client: TransactionClientContract
): Promise<{ storagePaths: string[] } | null | 'again'> {
  const { households, ...plan } = await lockHouseholds(id, client)
  const locked = await lockRows(id, plan, client)

  const person = await User.findOrFail(id, { client })
  if (person.deletedAt) return null
  if (person.password !== password) throw new PasswordException(PASSWORD_CHANGED)
  if (await hasMore(id, households, plan, locked, client)) return 'again'

  const storagePaths: string[] = []
  for (const household of plan.goes) storagePaths.push(...(await eraseLocked(household, client)))
  for (const { id: householdId } of plan.leaves) await endMembership({ id, householdId }, client)
  storagePaths.push(...(await erasePrivate(id, plan.staying, client)))

  await forgetNotifications(person, client)
  await erasePersonal(id, client)
  await forgetAnswered(person.email, client)
  await queueRemoval(person.email, client)
  await emptyRows(id, client)

  return { storagePaths }
}

/** Every household they ever belonged to, by id, and what becomes of each */
async function lockHouseholds(id: number, client: TransactionClientContract) {
  const plan: Plan & { households: Set<number> } = {
    ...{ goes: [], leaves: [], staying: [], households: new Set() },
  }
  const blocked: string[] = []

  for (const householdId of await householdsEver(id, client)) {
    const household = await lockHousehold({ householdId }, client).catch((error) => {
      // Deleted while this waited for it
      if (error instanceof HouseholdException) return null
      throw error
    })
    if (!household) continue

    plan.households.add(householdId)
    const members = await findMemberIds({ householdId }, client)
    if (household.ownerId === id && members.length > 1) blocked.push(household.name)
    else if (household.ownerId === id) plan.goes.push(household)
    else plan.staying.push(householdId)
    if (household.ownerId !== id && members.includes(id)) plan.leaves.push(household)
  }
  if (blocked.length > 0) throw new HouseholdException('household', ownsOthers(blocked))

  return plan
}

const ownsOthers = (names: string[]) =>
  `There are other members in ${names.map((name) => `"${name}"`).join(' and ')}, which you own. Pass it on to one of them or remove them first`

async function householdsEver(id: number, client: TransactionClientContract): Promise<number[]> {
  const rows: { id: number }[] = await client
    .from('household_members')
    .where('user_id', id)
    .orderBy('household_id')
    .select('household_id as id')
  return rows.map((row) => row.id)
}

type Locked = Record<'transactions' | 'scheduled_items' | 'loans', Set<number>>

/** Everything after the households, in the order of a write. The memberships come last. */
async function lockRows(
  id: number,
  { goes, staying }: Plan,
  client: TransactionClientContract
): Promise<Locked> {
  const locked = {} as Locked
  for (const [table, query] of rowsOf(id, { goes, staying }, client)) {
    const rows: { id: number }[] = await query.orderBy('id').forUpdate()
    locked[table] = new Set(rows.map((row) => row.id))
  }

  const deleted = goes.map((household) => household.id)
  // Theirs, those they were given rights on, which end, and those of former members of
  // what is deleted, whose balances are kept. Not those of people who have deleted their
  // login before: no write can use one, and nobody reads its balance
  await client.rawQuery(
    `select id from accounts where user_id = ?
        or id in (select account_id from account_permissions where user_id = ?)
        or id in (
          select from_account_id from transactions where household_id = any(?)
          union select to_account_id from transactions where household_id = any(?)
        )
      order by id for update`,
    [id, id, deleted, deleted]
  )
  await client.rawQuery(
    'select id from categories where household_id = any(?) order by id for update',
    [deleted]
  )
  // Not "for update", see "leaving_service.ts"
  await client.rawQuery('select id from users where id = ? for no key update', [id])
  await client.rawQuery(
    'select id from household_members where user_id = ? order by household_id for update',
    [id]
  )

  return locked
}

/** What is deleted or changed, from the first kind to lock to the last */
function rowsOf(
  id: number,
  { goes, staying }: Pick<Plan, 'goes' | 'staying'>,
  client: TransactionClientContract
) {
  const deleted = goes.map((household) => household.id)
  const from = (table: keyof Locked) => client.from(table).select(`${table}.id`)
  const either = (table: keyof Locked) =>
    from(table).where((one) =>
      one
        .whereIn(`${table}.household_id`, deleted)
        .orWhere((other) =>
          table === 'transactions'
            ? onlyEntriesGoingWith(other, { id }, staying)
            : onlyLoansGoingWith(other, { id }, staying)
        )
    )

  return [
    ['transactions', either('transactions')],
    [
      'scheduled_items',
      from('scheduled_items').where((one) =>
        one
          .whereIn('household_id', deleted)
          // Those that "endMembership" releases
          .orWhere((named) =>
            named
              .whereIn('household_id', staying)
              .where((theirs) =>
                theirs.where('account_owner_id', id).orWhere('personal_for_id', id)
              )
          )
      ),
    ],
    ['loans', either('loans')],
  ] as const
}

/** Whether a household, an entry, a cost or a loan was added before the last lock */
async function hasMore(
  id: number,
  households: Set<number>,
  plan: Plan,
  locked: Locked,
  client: TransactionClientContract
): Promise<boolean> {
  const now = await householdsEver(id, client)
  if (now.some((householdId) => !households.has(householdId))) return true

  for (const [table, query] of rowsOf(id, plan, client)) {
    const rows: { id: number }[] = await query
    if (rows.some((row) => !locked[table].has(row.id))) return true
  }
  return false
}

/** Deletes what nobody who stays could see. Returns the files, for after the commit. */
async function erasePrivate(
  id: number,
  staying: number[],
  client: TransactionClientContract
): Promise<string[]> {
  const idsOf = async (query: PromiseLike<{ id: number }[]>) => {
    const rows = await query
    return rows.map((row) => row.id)
  }
  // Both before anything is deleted, as each of the two is known by the other
  const entries = await idsOf(
    onlyEntriesGoingWith(client.from('transactions'), { id }, staying).select('transactions.id')
  )
  const loans = await idsOf(
    onlyLoansGoingWith(client.from('loans'), { id }, staying).select('loans.id')
  )
  const storagePaths = await storagePathsOfEntries(entries, client)

  // None of them paid a scheduled cost, as that is an expense
  await client.from('transactions').whereIn('id', entries).delete()
  await client.from('loans').whereIn('id', loans).delete()

  return storagePaths
}

/** Notifications of others that name them stay, without their name and address */
async function forgetNotifications({ id, email }: User, client: TransactionClientContract) {
  const received: { id: number }[] = await client
    .from('notification_recipients')
    .where('user_id', id)
    .select('notification_id as id')
  await client.from('notification_recipients').where('user_id', id).delete()
  // Those that nobody has any more, and the bills of their cards, which nobody sees now
  await client
    .from('notifications')
    .whereIn(
      'id',
      received.map((row) => row.id)
    )
    .whereNotExists(
      client
        .from('notification_recipients')
        .whereColumn('notification_recipients.notification_id', 'notifications.id')
    )
    .delete()
  await client
    .from('notifications')
    .whereIn('account_id', client.from('accounts').select('id').where('user_id', id))
    .delete()

  await client
    .from('notifications')
    .where('person_email', email)
    .update({ person_name: DELETED_NAME, person_email: null })
}

/** What belongs to them alone. Pushes on their way go with the devices. */
async function erasePersonal(id: number, client: TransactionClientContract) {
  for (const [table, column] of [
    ['remember_me_tokens', 'tokenable_id'],
    ['email_tokens', 'user_id'],
    ['push_subscriptions', 'user_id'],
    ['savings_targets', 'user_id'],
  ]) {
    await client.from(table).where(column, id).delete()
  }
}

/** Last, as PostgreSQL refuses to change the person after this */
async function emptyRows(id: number, client: TransactionClientContract) {
  const now = DateTime.now().toJSDate()
  await client.rawQuery(
    `update accounts set name = ?, opening_balance = 0, archived_at = ?, updated_at = ?,
        credit_limit = case when type = 'card' then 0 end,
        statement_day = case when type = 'card' then 1 end,
        due_day = case when type = 'card' then 1 end
      where user_id = ?`,
    [DELETED_ACCOUNT, now, now, id]
  )
  await client
    .from('users')
    .where({ id })
    .update({
      ...{ full_name: DELETED_NAME, email: null, email_verified_at: null },
      ...{ password: NO_PASSWORD, current_household_id: null },
      ...{ deleted_at: now, updated_at: now },
    })
}
