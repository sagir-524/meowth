import Household from '#models/household'
import Loan from '#models/loan'
import LoanShare from '#models/loan_share'
import Transaction from '#models/transaction'
import type User from '#models/user'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import logger from '@adonisjs/core/services/logger'
import { rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { attachmentsPath, saveWithAttachments } from '#services/attachments/attachment_service'
import { deleteHousehold } from '#services/households/household_deletion_service'
import { deleteLogin } from '#services/workflows/login_deletion_service'
import { joinHousehold } from '#services/households/household_service'
import type { Member } from '#services/members/member'
import { leaveHousehold, removeMember } from '#services/households/leaving_service'
import { saveRepaidAlert } from '#services/loans/loan_alert_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  updateLoan,
  updateRepayment,
} from '#services/loans/loan_service'
import { findLoan } from '#services/loans/loan_query_service'
import { listNotifications, markAllRead } from '#services/alerts/notification_service'
import {
  ALL,
  family,
  lending,
  PRIVATE,
  repaying,
  sharing,
  type Family,
} from '#tests/helpers/former_member'
import { createPerson, leave, memberFor } from '#tests/helpers/households'
import { IP, memberIn } from '#tests/helpers/invitations'
import { createAccount, giveAccess, waitForLocks } from '#tests/helpers/ledger'
import { behind, messages, type Work } from '#tests/helpers/races'
import type Account from '#models/account'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Sharing a loan at the same moment as anything else about the loan, or about the people
 * it is shared with. These need rows that other connections can see, so there is no
 * transaction around them, and all rows are deleted after each.
 */

const TABLES = [
  ...['scheduled_items', 'transactions', 'loans', 'notifications', 'reminder_days'],
  ...['accounts', 'households', 'users'],
]

const GONE = 'This loan no longer exists'
const CANNOT_MANAGE = 'You cannot change this loan. Whoever added it can let you manage it'
const NOT_A_MEMBER = 'This person is not in this household'
const NO_LONGER_MEMBER = 'You are no longer in this household'

type Options = { client?: TransactionClientContract }

const holding = (table: string, id: number) => (client: TransactionClientContract) =>
  client.rawQuery(`select id from ${table} where id = ? for update`, [id])
/** The last rows that leaving and deleting a login lock, so that they have all others */
const holdingMemberships =
  ({ id }: { id: number }) =>
  (client: TransactionClientContract) =>
    client.rawQuery('select id from household_members where user_id = ? for share', [id])
/**
 * As the request that records a repayment does it: with the news of it, and a file, for
 * which it takes the lock on the storage of the household last
 */
const repayAndTell = (loan: { id: number }, account: Account, member: Member) => async () => {
  const tmpPath = path.join(tmpdir(), `meowth-race-${randomUUID()}`)
  const content = '%PDF-1.4 slip'
  await writeFile(tmpPath, content)
  try {
    return await saveWithAttachments(
      async (client) => {
        const entry = await addRepayment(loan.id, repaying(account, 1), member, { client })
        await saveRepaidAlert(entry, member, client)
        return entry
      },
      { add: [{ tmpPath, name: 'slip.pdf', size: content.length }], removeIds: [] },
      member
    )
  } finally {
    await rm(tmpPath, { force: true })
  }
}
const removeLogin = (person: User) => () => deleteLogin(person, 'password', IP)

test.group('Sharing a loan at once with', (group) => {
  let home: Family
  const logged: string[] = []

  const removeAll = async () => {
    await rm(attachmentsPath(), { recursive: true, force: true })
    for (const table of TABLES) await db.from(table).delete()
  }

  group.each.setup(async () => {
    await limiter.clear(['memory'])
    logged.length = 0
    const { warn } = logger
    logger.warn = ((...args: unknown[]) => {
      logged.push(String(args.at(-1)))
      return (warn as (...all: unknown[]) => void).apply(logger, args)
    }) as typeof warn
    home = await family()
    return async () => {
      logger.warn = warn
      await removeAll()
    }
  })

  /** For a test that needs a new family for each of its ways */
  const startAgain = async () => {
    await removeAll()
    await limiter.clear(['memory'])
    home = await family()
    return home
  }

  /** Those who it is shared with by name, and whether everyone is */
  const saved = async ({ id }: { id: number }) => {
    const { sharedWithEveryone } = await Loan.findOrFail(id)
    const shares = await LoanShare.query().where('loanId', id).orderBy('userId')
    return {
      everyone: sharedWithEveryone,
      people: shares.map((one) => [one.userId, one.canManage]),
    }
  }
  const sees = async (member: Member, { id }: { id: number }) =>
    (await findLoan(member, id)) !== null

  /** What has to be so at any time, whatever happened */
  async function assertSound(assert: Assert) {
    const { rows } = await db.rawQuery(
      `select 'of a former member' as wrong from loan_shares s
          join household_members m using (household_id, user_id) where m.left_at is not null
        union all select 'of whoever added it' from loan_shares s
          join loans l on l.id = s.loan_id where l.created_by = s.user_id
        union all select 'needless' from loan_shares s
          join loans l on l.id = s.loan_id where l.shared_with_everyone and not s.can_manage`
    )
    assert.deepEqual(rows, [])
    assert.deepEqual(
      logged.filter((message) => message.includes('deadlock')),
      []
    )
  }

  /** What somebody can say about a loan that Cat can see and manage already, or not yet */
  const SAYINGS = {
    'by name': (cat: User) => sharing({ to: [cat] }),
    'by name, to manage': (cat: User) => sharing({ managedBy: [cat] }),
    'with everyone, and one to manage': (cat: User) => sharing({ managedBy: [cat] }, true),
    'with everyone': () => sharing({}, true),
    'no longer': () => PRIVATE,
  }

  for (const [title, inputFor] of Object.entries(SAYINGS)) {
    test(`the leaving or removal of someone, ${title}`, async ({ assert }) => {
      const { asAnn, asBen, asCat, cat, household } = home
      const bank = await createAccount({ userId: cat.id })
      for (const before of [false, true]) {
        // Where the first of the two waits, so where the second meets it
        for (const place of ['accounts', 'users', 'household_members'] as const) {
          for (const first of ['share', 'end']) {
            // The same family each time, with a new loan
            const { loan } = await createLoan(lending(null), asBen)
            await setSharing(loan.id, sharing({ managedBy: [cat] }), asBen)
            await addRepayment(loan.id, repaying(bank), asCat)
            if (!before) await setSharing(loan.id, PRIVATE, asBen)
            const input = inputFor(cat)
            const work: Work[] = [
              () => setSharing(loan.id, input, asBen),
              before ? () => leaveHousehold(asCat) : () => removeMember(cat.id, asAnn),
            ]
            if (first === 'end') work.reverse()
            const { id: membership } = await db
              .from('household_members')
              .where({ household_id: household.id, user_id: cat.id })
              .firstOrFail()
            const ids = { accounts: bank.id, users: cat.id, household_members: membership }

            // Without a word about her, there may be nothing of hers to wait for
            const named = input.people.length > 0
            const waits = named || before || input.everyone || place === 'accounts'
            const said = waits
              ? await behind(holding(place, ids[place]), ...work)
              : await messages(work.map((start) => start()))

            const what = `${before}, ${place}, ${first}`
            const refused = first === 'end' && named
            assert.deepEqual(said, [null, refused ? NOT_A_MEMBER : null], what)
            assert.lengthOf(await LoanShare.query().where('userId', cat.id), 0, what)
            const { everyone } = await saved(loan)
            assert.equal(everyone, !refused && input.everyone, what)
            await assertSound(assert)
            await joinHousehold(household.id, cat)
          }
        }
      }
    })
  }

  test('the leaving of whoever does it', async ({ assert }) => {
    const everyone = sharing({}, true)
    for (const who of ['creator', 'manager']) {
      for (const first of ['share', 'end']) {
        const { asBen, asCat, cat, ben, ann, oldLoan, asAnn } = await startAgain()
        await setSharing(oldLoan.id, sharing({ to: [ann], managedBy: [cat] }), asBen)
        const [actor, person] = who === 'creator' ? [asBen, ben] : [asCat, cat]
        const work: Work[] = [
          () => setSharing(oldLoan.id, everyone, actor),
          () => leaveHousehold(actor),
        ]
        if (first === 'end') work.reverse()

        const said = await behind(holding('users', person.id), ...work)

        assert.deepEqual(said, [null, first === 'end' ? NO_LONGER_MEMBER : null])
        await assertSound(assert)
        const now = await saved(oldLoan)
        assert.equal(now.everyone, first === 'share')
        // It stays with her either way
        assert.isTrue(await sees(asAnn, oldLoan))
      }
    }
  })

  test('the leaving of two others, whatever their order', async ({ assert }) => {
    const { asAnn, asBen, asCat, ben, cat, household, loan } = home
    const dan = await createPerson({ household, fullName: 'Dan' })
    const asDan = memberFor(dan)
    for (const people of [
      [cat, ben, dan],
      [dan, ben, cat],
    ]) {
      const works = [
        () => leaveHousehold(asDan),
        () => setSharing(loan.id, sharing({ managedBy: people }), asAnn),
        () => leaveHousehold(asBen),
        () => leaveHousehold(asCat),
      ]
      for (const work of [works, works.toReversed()]) {
        for (const { id } of [ben, cat, dan]) {
          const present = await db
            .from('household_members')
            .where({ household_id: household.id, user_id: id })
            .whereNull('left_at')
          if (present.length === 0) {
            await joinHousehold(
              household.id,
              [ben, cat, dan].find((one) => one.id === id)!
            )
          }
        }
        await setSharing(loan.id, sharing({ to: people }), asAnn)

        await messages(work.map((start) => start()))

        await assertSound(assert)
        assert.deepEqual(await saved(loan), { everyone: false, people: [] })
      }
    }
  })

  test('someone who joins or returns', async ({ assert }) => {
    for (const returns of [false, true]) {
      for (const first of ['share', 'join']) {
        const { asBen, household, oldLoan } = await startAgain()
        const dan = await createPerson(returns ? { household } : { household: null })
        const asDan = memberIn(dan, household)
        if (returns) {
          await setSharing(oldLoan.id, sharing({ managedBy: [dan] }), asBen)
          await leave(asDan)
        }
        const share = (options: Options) =>
          setSharing(oldLoan.id, sharing({}, true), asBen, options)
        const join = (options: Options) => joinHousehold(household.id, dan, options)
        const [one, other] = first === 'share' ? [share, join] : [join, share]

        const client = await db.transaction()
        try {
          await one({ client })
          // They may wait for each other, or not
          const second = other({})
          second.catch(() => {})
          await Promise.race([second.catch(() => {}), waitForLocks(1)])
          await client.commit()
          assert.deepEqual(await messages([second]), [null])
        } finally {
          if (!client.isCompleted) await client.rollback()
        }

        assert.isTrue(await sees(asDan, oldLoan))
        assert.isFalse((await findLoan(asDan, oldLoan.id))!.manage)
        await assertSound(assert)
      }
    }
  })

  test('sharing it otherwise', async ({ assert }) => {
    const { asAnn, asBen, asCat, ann, cat, oldLoan } = home
    const toAnn = sharing({ to: [ann], managedBy: [cat] })
    const toAll = sharing({ managedBy: [cat, ann] }, true)
    const hold = holding('loans', oldLoan.id)
    const share = (input: typeof PRIVATE, member: Member) => () =>
      setSharing(oldLoan.id, input, member)

    // The later one counts, all of it. Two that say the same are no clash
    await setSharing(oldLoan.id, sharing({ managedBy: [cat] }), asBen)
    for (const [one, other] of [
      [toAnn, toAll],
      [toAll, toAnn],
      [toAnn, toAnn],
      [toAll, toAll],
    ]) {
      assert.deepEqual(await behind(hold, share(one, asBen), share(other, asCat)), [null, null])
      const expected = other.people
        .filter((person) => person.manage || !other.everyone)
        .map(({ userId, manage }) => [userId, manage])
        .sort(([a], [b]) => Number(a) - Number(b))
      assert.deepEqual(await saved(oldLoan), { everyone: other.everyone, people: expected })
    }

    // Of two managers who shut each other out, the later one is told
    await setSharing(oldLoan.id, toAll, asBen)
    const [done, refused] = await behind(
      hold,
      share(sharing({ managedBy: [ann] }), asAnn),
      share(sharing({ managedBy: [cat] }), asCat)
    )
    assert.deepEqual([done, refused], [null, GONE])
    await setSharing(oldLoan.id, toAll, asBen)
    const second = await behind(
      hold,
      share(sharing({ managedBy: [cat] }, true), asCat),
      share(sharing({ managedBy: [ann] }), asAnn)
    )
    assert.deepEqual(second, [null, CANNOT_MANAGE])
    assert.deepEqual(await saved(oldLoan), { everyone: true, people: [[cat.id, true]] })
    await assertSound(assert)
  })

  test('sharing other loans with the same people, in another order', async ({ assert }) => {
    const { ann, ben, cat, household, asAnn, asBen, loan, oldLoan, loanOfBen } = home
    const people = [cat]
    for (let index = 0; index < 4; index++) people.push(await createPerson({ household }))
    const works = [loan, oldLoan, loanOfBen].map(
      ({ id, createdBy }, index) =>
        (everyone: boolean) => {
          const others = [...people, createdBy === ann.id ? ben : ann]
          const input = sharing({ managedBy: index % 2 ? others : others.toReversed() }, everyone)
          return setSharing(id, input, createdBy === ann.id ? asAnn : asBen)
        }
    )

    for (let round = 0; round < 8; round++) {
      const said = await messages(works.map((work, index) => work((round + index) % 2 === 0)))
      assert.deepEqual(said, [null, null, null])
      for (const { id } of [loan, oldLoan, loanOfBen]) {
        assert.lengthOf(await LoanShare.query().where('loanId', id), 6)
      }
    }
    await assertSound(assert)
  })

  /** What Cat does with a loan of Ben from the account of Ann, on that same account */
  const USES: Record<string, (id: number, home: Family, repayment: Transaction) => Work> = {
    'an edit':
      (id, { annBank, asCat }) =>
      () =>
        updateLoan(id, { ...lending(annBank), note: 'By Cat' }, asCat),
    'an edit of its money':
      (id, { annBank, asCat }) =>
      () =>
        updateLoan(id, { ...lending(annBank), amount: 900, note: 'By Cat' }, asCat),
    'a deletion':
      (id, { asCat }) =>
      () =>
        deleteLoan(id, asCat),
    'a repayment':
      (id, { annBank, asCat }) =>
      () =>
        addRepayment(id, repaying(annBank, 5), asCat),
    'a changed repayment':
      (_, { annBank, asCat }, { id }) =>
      () =>
        updateRepayment(id, repaying(annBank, 6), asCat),
  }

  for (const [title, use] of Object.entries(USES)) {
    /** Cat may record on the account of Ann, but not see it */
    async function prepare(before: (cat: User) => ReturnType<typeof sharing>) {
      const all = await startAgain()
      const { cat, annBank, asBen, asCat } = all
      await giveAccess(annBank, cat, { spend: true })
      const { loan } = await createLoan(lending(annBank), asBen)
      await setSharing(loan.id, sharing({ to: [cat] }), asBen)
      // One without repayments, so that it can be deleted
      const repayment =
        title === 'a deletion' ? null : await addRepayment(loan.id, repaying(annBank, 4), asCat)
      await setSharing(loan.id, before(cat), asBen)
      return { ...all, loan, work: use(loan.id, all, repayment!) }
    }
    const rowsOf = async ({ id }: Loan) => {
      const { person, amount, note } = await Loan.findOrFail(id)
      const entries = await Transaction.query().where('loanId', id).orderBy('id').pojo()
      return { person, amount, note, entries }
    }

    test(`${title}, by someone who loses the right to it`, async ({ assert }) => {
      for (const everyone of [false, true]) {
        const { asBen, loan, work } = await prepare((cat) =>
          sharing({ managedBy: [cat] }, everyone)
        )
        const before = await rowsOf(loan)

        const said = await behind((client) => setSharing(loan.id, PRIVATE, asBen, { client }), work)

        const changed = title === 'a changed repayment'
        assert.deepEqual(said, [changed ? 'This repayment no longer exists' : GONE])
        assert.deepEqual(await rowsOf(loan), before)
        assert.deepEqual(await saved(loan), { everyone: false, people: [] })
      }
    })

    test(`${title}, by someone who may then only see it`, async ({ assert }) => {
      for (const everyone of [false, true]) {
        const { asBen, asCat, cat, loan, work } = await prepare((one) =>
          sharing({ managedBy: [one] })
        )
        const before = await rowsOf(loan)
        const input = everyone ? sharing({}, true) : sharing({ to: [cat] })

        const said = await behind((client) => setSharing(loan.id, input, asBen, { client }), work)

        const repays = title.includes('repayment')
        assert.deepEqual(said, [repays ? null : CANNOT_MANAGE])
        assert.isTrue(await sees(asCat, loan))
        if (!repays) assert.deepEqual(await rowsOf(loan), before)
      }
    })

    test(`${title}, by someone who gets the right to it`, async ({ assert }) => {
      const { asBen, cat, loan, work } = await prepare(() => PRIVATE)
      const input = sharing({ managedBy: [cat] }, true)

      const said = await behind((client) => setSharing(loan.id, input, asBen, { client }), work)

      assert.deepEqual(said, [null])
      if (title === 'a deletion') assert.lengthOf(await LoanShare.all(), 0)
      // An edit writes the loan without undoing who sees it
      else assert.deepEqual(await saved(loan), { everyone: true, people: [[cat.id, true]] })
    })

    test(`${title}, saved before the right to it ends`, async ({ assert }) => {
      const { asBen, asCat, loan, work } = await prepare((cat) => sharing({ managedBy: [cat] }))
      const hide = () => setSharing(loan.id, PRIVATE, asBen)

      const said = await behind(holding('loans', loan.id), work, hide)

      if (title === 'a deletion') {
        assert.deepEqual(said, [null, GONE])
        assert.isNull(await Loan.find(loan.id))
        assert.lengthOf(await LoanShare.all(), 0)
        return
      }
      assert.deepEqual(said, [null, null])
      assert.isFalse(await sees(asCat, loan))
      const { note, entries } = await rowsOf(loan)
      assert.equal(note, title.startsWith('an edit') ? 'By Cat' : null)
      assert.lengthOf(entries, title === 'a repayment' ? 3 : 2)
    })
  }

  /** Whoever added a loan sees and manages it in any case, so only the membership can stop them */
  const OWN: Record<string, (home: Family) => Promise<unknown>> = {
    'a deletion': ({ oldLoan, asBen }) => deleteLoan(oldLoan.id, asBen),
    'an edit': ({ oldLoan, asBen }) => updateLoan(oldLoan.id, lending(null, 'New'), asBen),
    'a repayment': ({ oldLoan, benBank, asBen }) =>
      addRepayment(oldLoan.id, repaying(benBank), asBen),
    'hiding it': ({ oldLoan, asBen }) => setSharing(oldLoan.id, PRIVATE, asBen),
  }

  for (const [title, work] of Object.entries(OWN)) {
    test(`${title}, by whoever added it, who is removed meanwhile`, async ({ assert }) => {
      const { ben, cat, asAnn, asBen, asCat, oldLoan } = home
      await setSharing(oldLoan.id, sharing({ managedBy: [cat] }), asBen)

      const said = await behind(
        holding('loans', oldLoan.id),
        // Nothing here needs the loan, so it is over while the work still waits
        () => work(home),
        async () => {
          await removeMember(ben.id, asAnn)
          // Only so that this waits too, as the others here
          await db.from('loans').where('id', oldLoan.id).forUpdate().select('id')
        }
      )

      assert.isNull(said[1])
      assert.isNotNull(said[0], 'It was done by someone who had left')
      assert.isTrue(await sees(asCat, oldLoan))
      assert.deepEqual(await saved(oldLoan), { everyone: false, people: [[cat.id, true]] })
      await assertSound(assert)
    })
  }

  test('the deletion of the login of whoever added it', async ({ assert }) => {
    for (const which of ['oldLoan', 'loanOfBen'] as const) {
      for (const everyone of [false, true]) {
        // Shared first: the deletion waits for the loan, and finds it shared
        const { ben, cat, asBen, asCat, [which]: loan } = await startAgain()
        const input = everyone ? sharing({}, true) : sharing({ to: [cat] })
        const entries = await Transaction.query().where('loanId', loan.id)

        const said = await behind(
          (client) => setSharing(loan.id, input, asBen, { client }),
          removeLogin(ben)
        )

        assert.deepEqual(said, [null])
        assert.isTrue(await sees(asCat, loan))
        assert.lengthOf(await Transaction.query().where('loanId', loan.id), entries.length)
        await assertSound(assert)

        // And the other way round, it is gone
        const again = await startAgain()
        const late = await behind(holdingMemberships(again.ben), removeLogin(again.ben), () =>
          setSharing(again[which].id, everyone ? input : sharing({ to: [again.cat] }), again.asBen)
        )
        assert.deepEqual(late, [null, GONE])
        assert.isNull(await Loan.find(again[which].id))
        assert.lengthOf(await LoanShare.all(), 0)
        await assertSound(assert)
      }
    }
  })

  test('that deletion, by someone who manages it', async ({ assert }) => {
    for (const which of ['oldLoan', 'loanOfBen'] as const) {
      for (const first of ['share', 'delete']) {
        const { ben, cat, asAnn, asBen, asCat, [which]: loan } = await startAgain()
        await setSharing(loan.id, sharing({ managedBy: [cat] }), asBen)
        const work: Work[] = [
          () => setSharing(loan.id, sharing({ managedBy: [cat] }, true), asCat),
          removeLogin(ben),
        ]
        if (first === 'delete') work.reverse()

        assert.deepEqual(await behind(holding('users', ben.id), ...work), [null, null])

        for (const member of [asAnn, asCat]) assert.isTrue(await sees(member, loan))
        assert.deepEqual(await saved(loan), { everyone: true, people: [[cat.id, true]] })
        await assertSound(assert)
      }
    }
  })

  /** It was shared when the deletion looked for what goes, and not at its last lock */
  test('that deletion, while the last who sees it gives it up', async ({ assert }) => {
    for (const which of ['oldLoan', 'loanOfBen'] as const) {
      const { ben, cat, asBen, asCat, [which]: loan } = await startAgain()
      await setSharing(loan.id, sharing({ managedBy: [cat] }), asBen)

      const client = await db.transaction()
      let said: (string | null)[]
      try {
        await holdingMemberships(ben)(client)
        const removing = removeLogin(ben)()
        removing.catch(() => {})
        await waitForLocks(1)
        const hiding = setSharing(loan.id, PRIVATE, asCat)
        hiding.catch(() => {})
        await Promise.race([hiding.catch(() => {}), waitForLocks(2)])
        await client.commit()
        said = await messages([removing, hiding])
      } finally {
        if (!client.isCompleted) await client.rollback()
      }

      assert.deepEqual(said, [null, null])
      assert.isFalse(await sees(asCat, loan))
      // The one with an account of his has to wait for the deletion, which keeps it then
      if (which === 'oldLoan') assert.isNull(await Loan.find(loan.id))
      await assertSound(assert)
    }
  })

  test('the deletion of the login of someone it is shared with', async ({ assert }) => {
    for (const place of ['users', 'household_members']) {
      for (const input of ['by name', 'everyone', 'no longer'] as const) {
        for (const first of ['share', 'delete']) {
          const { ann, cat, asAnn, asBen, household, oldLoan } = await startAgain()
          const inputs = {
            'by name': sharing({ to: [ann], managedBy: [cat] }),
            'everyone': sharing({ managedBy: [ann] }, true),
            'no longer': sharing({ to: [ann] }),
          }
          await setSharing(oldLoan.id, sharing({ to: [cat] }), asBen)
          const work: Work[] = [
            () => setSharing(oldLoan.id, inputs[input], asBen),
            removeLogin(cat),
          ]
          if (first === 'delete') work.reverse()
          const { id } = await db
            .from('household_members')
            .where({ household_id: household.id, user_id: cat.id })
            .firstOrFail()

          const said = await behind(holding(place, place === 'users' ? cat.id : id), ...work)

          const refused = first === 'delete' && input === 'by name'
          assert.deepEqual(said, [null, refused ? NOT_A_MEMBER : null], `${place}, ${input}`)
          assert.lengthOf(await LoanShare.query().where('userId', cat.id), 0)
          assert.exists(await Loan.find(oldLoan.id))
          assert.equal(await sees(asAnn, oldLoan), !refused)
          await assertSound(assert)
        }
      }
    }
  })

  test('the deletion of the login of whoever does it', async ({ assert }) => {
    for (const first of ['share', 'delete']) {
      const { cat, asAnn, asBen, asCat, oldLoan } = await startAgain()
      await setSharing(oldLoan.id, sharing({ managedBy: [cat] }), asBen)
      const work: Work[] = [
        () => setSharing(oldLoan.id, sharing({}, true), asCat),
        removeLogin(cat),
      ]
      if (first === 'delete') work.reverse()

      const said = await behind(holding('users', cat.id), ...work)

      assert.deepEqual(said, [null, first === 'delete' ? NO_LONGER_MEMBER : null])
      assert.equal(await sees(asAnn, oldLoan), first === 'share')
      assert.isTrue(await sees(asBen, oldLoan))
      await assertSound(assert)
    }
  })

  test('the deletion of the household', async ({ assert }) => {
    for (const first of ['share', 'delete']) {
      const { asAnn, cat, asBen, asCat, household, loan } = await startAgain()
      await setSharing(loan.id, sharing({ managedBy: [cat] }), asAnn)
      for (const member of [asBen, asCat]) await leave(member)
      const work: Work[] = [
        () => setSharing(loan.id, sharing({}, true), asAnn),
        () => deleteHousehold(household.name, asAnn),
      ]
      if (first === 'delete') work.reverse()

      const said = await behind(holding('loans', loan.id), ...work)

      assert.deepEqual(said, [null, first === 'delete' ? GONE : null])
      assert.isNull(await Household.find(household.id))
      assert.lengthOf(await Loan.all(), 0)
      assert.lengthOf(await LoanShare.all(), 0)
      await assertSound(assert)
    }
  })

  for (const [title, end] of Object.entries({
    'leaves the household': (_: User, member: Member) => () => leaveHousehold(member),
    'deletes their login': (person: User) => removeLogin(person),
  })) {
    test(`a repayment, whose news is for someone who ${title}`, async ({ assert }) => {
      // Whoever added the loan, and one of those it is shared with
      for (const who of ['ben', 'dan'] as const) {
        // The account it is on is of the one who pays, or of the one who goes
        for (const onTheirs of [false, true]) {
          for (const first of ['repay', 'end']) {
            const { ann, ben, cat, asAnn, asBen, asCat, household, oldLoan } = await startAgain()
            const dan = await createPerson({ household, fullName: 'Dan' })
            const person = { ben, dan }[who]
            const member = memberFor(person)
            const bank = await createAccount({ userId: onTheirs ? person.id : cat.id })
            await giveAccess(bank, cat, ALL)
            await setSharing(oldLoan.id, sharing({ to: [cat, dan], managedBy: [ann] }), asBen)
            const work: Work[] = [repayAndTell(oldLoan, bank, asCat), end(person, member)]
            if (first === 'end') work.reverse()

            // Where the news is saved, with the loan and the account held
            const said = await behind(holding('users', person.id), ...work)

            const what = `${who}, ${onTheirs}, ${first}`
            // Whoever has gone takes their account with them
            const refused = onTheirs && first === 'end'
            assert.isNull(said[first === 'end' ? 0 : 1], what)
            const paid = said[first === 'end' ? 1 : 0]
            if (refused) assert.isNotNull(paid, what)
            else assert.isNull(paid, what)
            const kinds = async (user: User) => {
              const { items } = await listNotifications(user)
              return items.map(({ notification }) => notification.kind)
            }
            const news = refused ? [] : ['loan_repaid']
            assert.deepEqual(await kinds(ann), [...news, 'loan_shared'], what)
            assert.deepEqual(await kinds(cat), ['loan_shared'], what)
            assert.deepEqual(await kinds(person), [], what)
            const kept = await Transaction.query().where('loanId', oldLoan.id)
            assert.lengthOf(kept, refused ? 0 : 1, what)
            assert.isTrue(await sees(asAnn, oldLoan), what)
            await assertSound(assert)
          }
        }
      }
    })
  }

  /** In no order at all, to find a pair of locks that nobody thought of */
  test('everything together', async ({ assert }) => {
    for (let round = 0; round < 10; round++) {
      const all = await startAgain()
      const { ann, ben, cat, asAnn, asBen, asCat, household, annBank, benBank } = all
      const { loan, loanOfBen, oldLoan } = all
      const dan = await createPerson({ household, fullName: 'Dan' })
      const guest = await createPerson({ household: null })
      const asDan = memberFor(dan)
      const [catBank, danBank] = [
        await createAccount({ userId: cat.id }),
        await createAccount({ userId: dan.id }),
      ]
      for (const person of [ann, dan]) await giveAccess(catBank, person, ALL)
      await setSharing(loan.id, sharing({ managedBy: [cat, dan] }), asAnn)
      await setSharing(loanOfBen.id, sharing({ managedBy: [dan] }, true), asBen)
      await setSharing(oldLoan.id, sharing({ to: [dan], managedBy: [ann, cat] }), asBen)

      const staying: Work[] = [
        () => setSharing(loan.id, sharing({ managedBy: [dan], to: [ben] }, round % 2 === 0), asAnn),
        () => addRepayment(loan.id, repaying(annBank, 1), asAnn),
        () => addRepayment(loan.id, repaying(danBank, 1), asDan),
      ]
      const others: Work[] = [
        () => setSharing(oldLoan.id, sharing({ managedBy: [cat, dan] }), asAnn),
        () => setSharing(oldLoan.id, sharing({ to: [ann] }, true), asCat),
        () => setSharing(loanOfBen.id, sharing({ to: [cat, ann] }), asDan),
        () => addRepayment(oldLoan.id, repaying(catBank, 1), asDan),
        () => addRepayment(loan.id, repaying(catBank, 1), asAnn),
        () => addRepayment(loanOfBen.id, repaying(benBank, 1), asAnn),
        () => updateLoan(loan.id, { ...lending(annBank), note: 'New' }, asDan),
        () => updateLoan(oldLoan.id, lending(null, 'New'), asCat),
        () => deleteLoan(oldLoan.id, asAnn),
        () => leaveHousehold(asCat),
        () => joinHousehold(household.id, guest),
        () => markAllRead(cat),
        () => markAllRead(ben),
        repayAndTell(loan, danBank, asDan),
        repayAndTell(loanOfBen, danBank, asDan),
        repayAndTell(oldLoan, annBank, asAnn),
        repayAndTell(loan, annBank, asAnn),
      ]
      const end = round % 3 === 0 ? removeLogin(ben) : () => removeMember(ben.id, asAnn)
      const work = [end, ...staying, ...others]
      // Another order each time
      const shift = (round * 5) % work.length
      const mixed = [...work.slice(shift), ...work.slice(0, shift)]
      const said = await messages(mixed.map((start) => start()))

      assert.isNull(said[mixed.indexOf(end)])
      for (const one of staying.slice(1)) assert.isNull(said[mixed.indexOf(one)])
      assert.isNull(said[mixed.indexOf(others[10])])
      await assertSound(assert)
      const people = await LoanShare.query().whereIn('userId', [ben.id, cat.id])
      assert.lengthOf(people, 0)
      assert.isTrue(await sees(asAnn, loan))
    }
  }).timeout(60_000)
})
