import Account from '#models/account'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Invitation from '#models/invitation'
import Notification from '#models/notification'
import Transaction from '#models/transaction'
import User from '#models/user'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import logger from '@adonisjs/core/services/logger'
import { createAccount as addAccount, updateAccount } from '#services/accounts/account_service'
import { setAccess } from '#services/access/account_sharing_service'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { setDefaultLimit, setSavingsTarget } from '#services/planning/budget_service'
import { today } from '#utils/dates'
import { deleteHousehold } from '#services/households/household_deletion_service'
import { deleteLogin } from '#services/workflows/login_deletion_service'
import { hashToken, issueToken } from '#services/auth/email_token_service'
import { createHousehold, switchHousehold } from '#services/households/household_service'
import { answerInvitation, DELETED_NAME, invite } from '#services/households/invitation_service'
import { notifyInvited } from '#services/households/invitation_alert_service'
import { leaveHousehold, removeMember } from '#services/households/leaving_service'
import { countCash, createEntry, deleteEntry, updateEntry } from '#services/ledger/ledger_service'
import { sweepLimitChecks } from '#services/planning/limit_check_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { markAllRead } from '#services/alerts/notification_service'
import { passOnHousehold } from '#services/households/passing_on_service'
import { resetPasswordWithLink } from '#services/auth/password_reset_service'
import { runReminders } from '#services/planning/reminder_service'
import { createScheduledItem, markPaid } from '#services/planning/scheduled_item_service'
import { benEverywhere } from '#tests/helpers/deleted_login'
import { costing, earn, lending, move, repaying, spend } from '#tests/helpers/former_member'
import { balancesOf } from '#tests/helpers/household_to_delete'
import { createOtherHousehold, createPerson, leave } from '#tests/helpers/households'
import { invitationsSettled, inviteTo, IP, memberIn } from '#tests/helpers/invitations'
import { createAccount, waitForLocks } from '#tests/helpers/ledger'
import { forgetMails } from '#tests/helpers/mail'
import { behind, messages, type Work } from '#tests/helpers/races'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { rm } from 'node:fs/promises'

/**
 * Deleting a login at the same moment as anything else that this person or others in
 * their households do. These need rows that other connections can see, so there is no
 * transaction around them, and all rows are deleted after each.
 */

const TABLES = [
  ...['scheduled_items', 'transactions', 'loans', 'notifications', 'reminder_days'],
  ...['accounts', 'households', 'users'],
]

const HAS_MEMBERS = /^There are other members in "Family", which you own/

type Home = Awaited<ReturnType<typeof benEverywhere>>

const remove = (person: User) => () => deleteLogin(person, 'password', IP)
const holding = (table: string, id: number) => (client: TransactionClientContract) =>
  client.rawQuery(`select id from ${table} where id = ? for update`, [id])
/**
 * The last rows that the deletion locks, so that it has all others by then. "for
 * share", as every write takes them: that can still pass
 */
const holdingMemberships =
  ({ id }: User) =>
  (client: TransactionClientContract) =>
    client.rawQuery('select id from household_members where user_id = ? for share', [id])

test.group('Deleting a login at once with', (group) => {
  const logged: string[] = []

  group.each.setup(async () => {
    forgetMails()
    await limiter.clear(['memory'])
    logged.length = 0
    const { warn } = logger
    logger.warn = ((...args: unknown[]) => {
      logged.push(String(args.at(-1)))
      return (warn as (...all: unknown[]) => void).apply(logger, args)
    }) as typeof warn
    return async () => {
      logger.warn = warn
      await invitationsSettled()
      for (const table of TABLES) await db.from(table).delete()
      await rm(attachmentsPath(), { recursive: true, force: true })
    }
  })

  const noDeadlock = (assert: Assert) =>
    assert.deepEqual(
      logged.filter((message) => message.includes('deadlock')),
      []
    )

  /** What has to be so whenever a login is gone, whatever happened at that moment */
  async function assertGone(assert: Assert, { id }: User) {
    const person = await User.findOrFail(id)
    assert.isNotNull(person.deletedAt)
    assert.isNull(person.email as string | null)
    assert.lengthOf(await HouseholdMember.query().where('userId', id).whereNull('leftAt'), 0)
    assert.lengthOf(await Household.query().where('ownerId', id), 0)
    for (const table of ['push_subscriptions', 'email_tokens', 'savings_targets']) {
      assert.lengthOf(await db.from(table).where('user_id', id), 0, table)
    }
    assert.lengthOf(await db.from('remember_me_tokens').where('tokenable_id', id), 0)
    assert.lengthOf(await db.from('notification_recipients').where('user_id', id), 0)
    const accounts = await Account.query().where('userId', id)
    assert.isTrue(accounts.every(({ name, archivedAt }) => name === 'Account' && archivedAt))
    // By the rule itself, which asks nothing of who has left
    const alone = await Transaction.query()
      .whereNot('type', 'expense')
      .whereNot('type', 'loan')
      .where((from) => from.where('fromOwnerId', id).orWhereNull('fromOwnerId'))
      .where((to) => to.where('toOwnerId', id).orWhereNull('toOwnerId'))
      .where('createdBy', id)
    assert.lengthOf(alone, 0)
  }

  test('itself', async ({ assert }) => {
    const { ben } = await benEverywhere()

    const twice = await behind(holding('users', ben.id), remove(ben), remove(ben))

    assert.deepEqual(twice, [null, null])
    await assertGone(assert, ben)
    noDeadlock(assert)
  })

  test('the login of someone in the same households', async ({ assert }) => {
    for (const reversed of [false, true]) {
      const { ben, cat, household, past, annBank } = await benEverywhere()
      const before = await balancesOf([annBank])
      const work = [remove(ben), remove(cat)]
      if (reversed) work.reverse()

      const said = await behind(holding('households', household.id), ...work)

      assert.deepEqual(said, [null, null])
      for (const person of [ben, cat]) await assertGone(assert, person)
      for (const { id } of [household, past]) assert.exists(await Household.find(id))
      assert.deepEqual(await balancesOf([annBank]), before)
      noDeadlock(assert)
    }
  })

  test('leaving, or being removed', async ({ assert }) => {
    const ways: [string, (home: Home) => Work][] = [
      [
        'leaving',
        ({ asBen }) =>
          () =>
            leaveHousehold(asBen),
      ],
      [
        'removed',
        ({ ben, asAnn }) =>
          () =>
            removeMember(ben.id, asAnn),
      ],
    ]
    for (const [way, end] of ways) {
      for (const first of ['end', 'delete']) {
        const home = await benEverywhere()
        const { ben, household } = home
        const work = [end(home), remove(ben)]
        if (first === 'delete') work.reverse()

        const said = await behind(holding('households', household.id), ...work)

        const refused = way === 'removed' && first === 'delete'
        assert.deepEqual(said, [null, refused ? 'This person is not in this household' : null])
        await assertGone(assert, ben)
        noDeadlock(assert)
      }
    }
  })

  test('getting a household from its owner', async ({ assert }) => {
    for (const first of ['pass on', 'delete']) {
      const { ben, asAnn, household } = await benEverywhere()
      const work = [() => passOnHousehold(ben.id, asAnn), remove(ben)]
      if (first === 'delete') work.reverse()

      const [one, two] = await behind(holding('households', household.id), ...work)

      assert.isNull(one)
      if (first === 'delete') {
        assert.equal(two, 'This person is not in this household')
        await assertGone(assert, ben)
      } else {
        // The whole of it is refused, for the other households too
        assert.match(two!, HAS_MEMBERS)
        await ben.refresh()
        assert.isNull(ben.deletedAt)
        assert.lengthOf(await Household.query().where('ownerId', ben.id), 2)
      }
      noDeadlock(assert)
    }
  })

  test('the deletion of a household that they are in or have left', async ({ assert }) => {
    for (const reversed of [false, true]) {
      const { ben, cat, asAnn, asBen, household, catWallet, annBank } = await benEverywhere()
      await leave(memberIn(cat, household))
      await leave(asBen)
      const before = await balancesOf([catWallet])
      const work = [remove(ben), () => deleteHousehold('Family', asAnn)]
      if (reversed) work.reverse()

      const said = await behind(holding('households', household.id), ...work)

      assert.deepEqual(said, [null, null])
      await assertGone(assert, ben)
      assert.isNull(await Household.find(household.id))
      assert.deepEqual(await balancesOf([catWallet]), before)
      assert.deepEqual(await balancesOf([annBank]), { 'Ann bank': 90_000 })
      noDeadlock(assert)
    }
  })

  test('an answer to an invitation', async ({ assert }) => {
    for (const answer of ['accepted', 'declined'] as const) {
      for (const first of ['answer', 'delete']) {
        const { ben } = await benEverywhere()
        const { household: club } = await createOtherHousehold('Club')
        const { email: address } = ben
        const { id } = await inviteTo(club, address)
        const work = [() => answerInvitation(id, answer, ben), remove(ben)]
        if (first === 'delete') work.reverse()

        const said = await behind(holding('users', ben.id), ...work)

        // A household that they had only just joined is left again
        assert.deepEqual(said, first === 'answer' ? [null, null] : [null, 'deleted'])
        await assertGone(assert, ben)
        const { email, outcome } = await Invitation.findOrFail(id)
        assert.deepEqual(
          [email, outcome],
          first === 'answer' ? [DELETED_NAME, answer] : [address, null]
        )
        const told = await Notification.query().where('householdId', club.id)
        assert.lengthOf(told, first === 'answer' ? 1 : 0)
        assert.isTrue(told.every((one) => one.personEmail === null))
        noDeadlock(assert)
      }
    }
  })

  test('an invitation to them, and the news of it', async ({ assert }) => {
    for (const first of ['others', 'delete']) {
      const { ben } = await benEverywhere()
      const { email } = ben
      const { household: club, owner } = await createOtherHousehold('Club')
      const { household: team, owner: coach } = await createOtherHousehold('Team')
      // Not told yet, as if the web server had stopped
      const { id } = await Invitation.create({
        ...{ householdId: club.id, invitedBy: owner.id, email, hash: hashToken(email) },
        expiresAt: ben.createdAt.plus({ days: 7 }),
      })
      const work: Work[] = [
        () => notifyInvited(id),
        () => invite(email, memberIn(coach, team), IP, Promise.resolve()),
      ]
      // Inviting waits for nobody, so it goes in between
      const hold = holding('users', ben.id)
      const said =
        first === 'others'
          ? await behind(hold, work[0], remove(ben))
          : await behind(hold, remove(ben), work[0])
      await work[1]()
      await invitationsSettled()

      assert.deepEqual(said, [null, null])
      await assertGone(assert, ben)
      assert.isNull(await Notification.findBy('kind', 'invited'))
      // Both stay for whoever sent them, as for an address without an account
      const invitations = await Invitation.query().where({ email }).orderBy('id')
      assert.deepEqual(
        invitations.map(({ invitedBy }) => invitedBy),
        [owner.id, coach.id]
      )
      await Invitation.query().delete()
      noDeadlock(assert)
    }
  })

  test('a new password', async ({ assert }) => {
    const password = 'another password'
    for (const first of ['reset', 'delete']) {
      const { ben } = await benEverywhere()
      const { token } = await issueToken(ben, 'reset_password', 1)
      const input = { password, passwordConfirmation: password }
      let reset: User | null | undefined
      const work: Work[] = [
        async () => {
          reset = await resetPasswordWithLink(hashToken(token), input, IP)
        },
        remove(ben),
      ]
      if (first === 'delete') work.reverse()

      const said = await behind(holding('users', ben.id), ...work)

      assert.isNull(said[0])
      if (first === 'reset') {
        // They typed the one of before
        assert.match(said[1]!, /^Your password has just been changed/)
        assert.exists(reset)
        await ben.refresh()
        assert.isNull(ben.deletedAt)
      } else {
        assert.equal(said[1], 'deleted')
        assert.notExists(reset)
        await assertGone(assert, ben)
      }
      noDeadlock(assert)
    }
  })

  test('a new household of theirs', async ({ assert }) => {
    for (const first of ['create', 'delete']) {
      const { ben } = await benEverywhere()
      const work = [() => createHousehold({ name: 'New' }, ben), remove(ben)]
      if (first === 'delete') work.reverse()

      const said = await behind(holding('users', ben.id), ...work)

      assert.deepEqual(said, first === 'create' ? [null, null] : [null, 'deleted'])
      await assertGone(assert, ben)
      assert.isNull(await Household.findBy('name', 'New'))
      noDeadlock(assert)
    }
  })

  test('anything else that would be theirs, which comes after', async ({ assert }) => {
    const fields = { name: 'New bank', openingBalance: 5 }
    const works: ((home: Home) => Promise<unknown>)[] = [
      ({ ben }) => addAccount('bank', fields, ben),
      ({ ben }) => setSavingsTarget(ben, 900),
      ({ ben }) => User.rememberMeTokens.create(ben, '10 days'),
      ({ ben }) => issueToken(ben, 'verify_email', 1),
      ({ ben, office }) => switchHousehold(office.id, ben),
    ]
    for (const [index, work] of works.entries()) {
      const home = await benEverywhere()
      const said = await behind(holdingMemberships(home.ben), remove(home.ben), () => work(home))

      assert.deepEqual(said, [null, 'deleted'], `${index}`)
      await assertGone(assert, home.ben)
      noDeadlock(assert)
    }
  })

  type Options = { client?: TransactionClientContract }
  /** What is written in his households, by him or by others */
  const WRITES: Record<string, (home: Home, options: Options) => Promise<unknown>> = {
    'a transfer that only he sees': ({ benBank, benCash, asBen }, options) =>
      createEntry(move(benBank, benCash, 9), asBen, options),
    'an income of his in another household': async ({ benBank, asWorker, office }, options) => {
      const category = await db
        .from('categories')
        .where({ household_id: office.id, kind: 'income' })
        .firstOrFail()
      return createEntry(earn(benBank, category, 9), asWorker, options)
    },
    'an expense of Ann on his account': ({ benBank, food, asAnn }, options) =>
      createEntry(spend(benBank, food, 9), asAnn, options),
    'an expense of Ann for him': ({ annBank, food, asAnn, ben }, options) =>
      createEntry(spend(annBank, food, 9, ben.id), asAnn, options),
    'a transfer to someone else': ({ benCash, catWallet, asBen }, options) =>
      createEntry(move(benCash, catWallet, 9), asBen, options),
    'a changed entry of his': ({ hidden, benBank, benCash, asBen }, options) =>
      updateEntry(hidden.id, move(benCash, benBank, 9), asBen, options),
    'an entry of his that becomes one of others': (
      { hidden, benBank, catWallet, asBen },
      options
    ) => updateEntry(hidden.id, move(benBank, catWallet, 9), asBen, options),
    'a deleted entry of his': ({ hidden, asBen }, options) =>
      deleteEntry(hidden.id, asBen, options),
    'a loan': ({ benBank, asBen }, options) => createLoan(lending(benBank), asBen, options),
    'a repayment of his loan on the account of Ann': ({ loanOfBen, annBank, asBen }, options) =>
      addRepayment(loanOfBen.id, repaying(annBank, 9), asBen, options),
    'a scheduled cost': ({ benBank, food, asBen, ben }, options) =>
      createScheduledItem(costing('New', food, benBank, ben.id), asBen, options),
    'a paid cost': ({ rent, benBank, asAnn }, options) =>
      markPaid(
        rent.id,
        { dueOn: today(), amount: 700, date: today(), fromAccountId: benBank.id },
        asAnn,
        options
      ),
    'a cash count': ({ benCash, asBen }, options) =>
      countCash({ accountId: benCash.id, countedAmount: 3 }, asBen, options),
  }

  for (const [title, write] of Object.entries(WRITES)) {
    test(`${title}, saved first`, async ({ assert }) => {
      const home = await benEverywhere()
      const { ben, annBank, catWallet } = home
      let after: object
      const said = await behind(async (client) => {
        await write(home, { client })
        after = await balancesIn(client, [annBank.id, catWallet.id])
      }, remove(ben))

      assert.deepEqual(said, [null])
      await assertGone(assert, ben)
      assert.deepEqual(await balancesIn(db.connection(), [annBank.id, catWallet.id]), after!)
      noDeadlock(assert)
    })

    test(`${title}, which comes after`, async ({ assert }) => {
      const home = await benEverywhere()
      const { ben, annBank, catWallet } = home
      const before = await balancesIn(db.connection(), [annBank.id, catWallet.id])

      const client = await db.transaction()
      let said: (string | null)[]
      try {
        await holdingMemberships(ben)(client)
        const removing = remove(ben)()
        removing.catch(() => {})
        await waitForLocks(1)
        const writing = write(home, {})
        writing.catch(() => {})
        // It waits for the deletion, or is done and goes or stays by the same rule
        await Promise.race([writing.catch(() => {}), waitForLocks(2)])
        await client.commit()
        said = await messages([removing, writing])
      } finally {
        if (!client.isCompleted) await client.rollback()
      }

      assert.isNull(said[0])
      await assertGone(assert, ben)
      const balances = await balancesIn(db.connection(), [annBank.id, catWallet.id])
      if (said[1] !== null) assert.deepEqual(balances, before)
      noDeadlock(assert)
    })
  }

  /** What the entries did to these accounts, by PostgreSQL alone */
  async function balancesIn(
    client: Pick<TransactionClientContract, 'rawQuery'>,
    accountIds: number[]
  ): Promise<{ id: number; sum: number }[]> {
    const { rows } = await client.rawQuery(
      `select accounts.id, coalesce(sum(
          case when to_account_id = accounts.id then amount else -amount end
        ), 0) as sum
        from accounts left join transactions on accounts.id in (from_account_id, to_account_id)
        where accounts.id = any(?) group by 1 order by 1`,
      [accountIds]
    )
    return rows
  }

  test('an entry saved after it had locked those of before', async ({ assert }) => {
    const { ben, asBen, benBank, benCash, lonely } = await benEverywhere()
    const spare = await createAccount({ userId: ben.id, name: 'Spare' })
    const client = await db.transaction()
    let removing: Promise<unknown>
    try {
      // It is past the entries, and waits for an account
      await holding('accounts', benBank.id)(client)
      removing = remove(ben)()
      removing.catch(() => {})
      await waitForLocks(1)
      const late = await createEntry(move(benBank, benCash, 9), asBen, { client })
      await client.commit()
      assert.deepEqual(await messages([removing]), [null])
      assert.isNull(await Transaction.find(late.id))
    } finally {
      if (!client.isCompleted) await client.rollback()
    }

    await assertGone(assert, ben)
    assert.isNull(await Transaction.find(lonely.id))
    assert.exists(await Account.find(spare.id))
    noDeadlock(assert)
  })

  /** In no order at all, to find a pair of locks that nobody thought of */
  test('everything together', async ({ assert }) => {
    for (let round = 0; round < 6; round++) {
      const home = await benEverywhere()
      const { ben, cat, asAnn, asBen, asCat, asWorker, annBank, benBank, benCash } = home
      const { catWallet, food, household, office, loan, past } = home
      const friend = await createPerson({ household: null })
      const { household: club } = await createOtherHousehold('Club')
      const invitation = await inviteTo(club, ben.email)
      const before = await balancesOf([annBank, catWallet])
      const morning = new Date(`${today()}T06:00:00Z`)
      const paid = { dueOn: today(), amount: 7, date: today() }

      /** Of others, which nothing may stop */
      const others: Work[] = [
        () => createEntry(spend(annBank, food, 5), asAnn),
        () => createEntry(spend(catWallet, food, 6), asCat),
        () => addRepayment(loan.id, repaying(annBank, 1), asAnn),
      ]
      const own: Work[] = [
        () => createEntry(move(benBank, benCash, 7), asBen),
        () => createEntry(earn(benCash, home.salary, 9), asBen),
        () => createEntry(spend(benBank, food, 8), asAnn),
        () => createEntry(spend(benCash, home.food, 1, ben.id), asBen),
        () => markPaid(home.rent.id, { ...paid, fromAccountId: benBank.id }, asAnn),
        () => createScheduledItem(costing('New', food, benBank, ben.id), asBen),
        () => updateAccount(benBank.id, { name: 'New name', openingBalance: 1 } as any, asBen),
        () => setAccess(benBank.id, cat.id, { view: true, spend: true, manage: false }, asBen),
        () => setDefaultLimit(asAnn, food.id, 5),
        () => leaveHousehold(asWorker),
        () => switchHousehold(office.id, ben),
        () => createHousehold({ name: 'New' }, ben),
        () => answerInvitation(invitation.id, 'accepted', ben),
        () => invite(friend.email, asAnn, IP, Promise.resolve()),
        () => markAllRead(ben),
        () => runReminders(morning),
        () => sweepLimitChecks(),
        () => setSavingsTarget(ben, 5),
        () => issueToken(ben, 'reset_password', 1),
      ]
      const work = [remove(ben), ...others, ...own]
      // Another order each time
      const shift = (round * 5) % work.length
      const mixed = [...work.slice(shift), ...work.slice(0, shift)]
      const said = await messages(mixed.map((start) => start()))

      const at = (one: Work) => said[mixed.indexOf(one)]
      // Unless he got a household with others at that moment, which nothing here does
      assert.isNull(at(work[0]))
      await assertGone(assert, ben)
      for (const one of others) assert.isNull(at(one))
      const after = await balancesOf([annBank, catWallet])
      assert.equal(after['Cat wallet'], before['Cat wallet'] - 6)
      assert.equal(after['Ann bank'], before['Ann bank'] - 5 + 1)
      for (const { id } of [household, office, past]) assert.exists(await Household.find(id))
      await invitationsSettled()
      await limiter.clear(['memory'])
    }
  })

  test('someone who joins one of their households', async ({ assert }) => {
    for (const first of ['join', 'delete']) {
      const { ben, alone } = await benEverywhere()
      const guest = await createPerson({ household: null })
      const { id } = await inviteTo(alone, guest.email)
      const work = [() => answerInvitation(id, 'accepted', guest), remove(ben)]
      if (first === 'delete') work.reverse()

      const [one, two] = await behind(holding('households', alone.id), ...work)

      assert.isNull(one)
      if (first === 'join') {
        assert.match(two!, /^There are other members in "Alone"/)
        assert.exists(await Household.find(alone.id))
      } else {
        assert.equal(two, 'This invitation does not exist')
        await assertGone(assert, ben)
      }
      noDeadlock(assert)
    }
  })
})
