import Account from '#models/account'
import AccountPermission from '#models/account_permission'
import Attachment from '#models/attachment'
import type Category from '#models/category'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import Loan from '#models/loan'
import Transaction from '#models/transaction'
import type User from '#models/user'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import { DateTime } from 'luxon'
import { rm } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  accessTo,
  canSpendFromAny,
  changeableEntries,
  viewableAccountIds,
  type Rights,
} from '#services/access/account_access_service'
import {
  canManageLoan,
  canSeeEntry,
  canSeeLoan,
  viewersOfLoan,
} from '#services/access/visibility_service'
import { setAccess } from '#services/access/account_sharing_service'
import {
  archiveAccount,
  deleteAccount,
  restoreAccount,
  updateAccount,
  type AccountInput,
} from '#services/accounts/account_service'
import { attachmentsPath, saveWithAttachments } from '#services/attachments/attachment_service'
import { addDays, today } from '#utils/dates'
import type { Member } from '#services/members/member'
import { countCash, createEntry, deleteEntry, updateEntry } from '#services/ledger/ledger_service'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  deleteRepayment,
  updateLoan,
  updateRepayment,
} from '#services/loans/loan_service'
import { findLoan, loanActions } from '#services/loans/loan_query_service'
import { setSharing, sharingOf } from '#services/loans/loan_sharing_service'
import {
  createScheduledItem,
  deleteScheduledItem,
  markPaid,
  updateScheduledItem,
  type ScheduledItemInput,
} from '#services/planning/scheduled_item_service'
import { archivedBalanceWarnings } from '#services/ledger/entry_query_service'
import {
  createOtherHousehold,
  createPerson,
  enter,
  memberFor,
  removePeople,
} from '#tests/helpers/households'
import {
  cardFields,
  createAccount,
  createCategory,
  giveAccess,
  insertEntry,
  waitForLocks,
} from '#tests/helpers/ledger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import AccessException from '#exceptions/access_exception'

const details = () => ({ date: today(), note: null as string | null })

const NOTHING: Rights = { view: false, spend: false, manage: false }

/** All eight ways to set the switches */
const COMBINATIONS: Rights[] = [false, true].flatMap((view) =>
  [false, true].flatMap((spend) => [false, true].map((manage) => ({ view, spend, manage })))
)

const spend = (from: Account, category: Category, amount = 100) => ({
  ...details(),
  type: 'expense' as const,
  amount,
  fromAccountId: from.id,
  categoryId: category.id,
})
const earn = (to: Account, category: Category, amount = 100) => ({
  ...details(),
  type: 'income' as const,
  amount,
  toAccountId: to.id,
  categoryId: category.id,
})
const move = (from: Account, to: Account, amount = 100) => ({
  ...details(),
  type: 'transfer' as const,
  amount,
  fromAccountId: from.id,
  toAccountId: to.id,
})
const lending = (account: Account | null, direction: 'lent' | 'borrowed' = 'lent') => ({
  ...details(),
  person: 'Rahim',
  direction,
  amount: 1_000,
  dueOn: null,
  accountId: account?.id ?? null,
})
const repaying = (account: Account, amount = 10) => ({
  ...details(),
  amount,
  accountId: account.id,
})
const costing = (category: Category, account: Account | null): ScheduledItemInput => ({
  name: 'Rent',
  amount: 500,
  categoryId: category.id,
  accountId: account?.id ?? null,
  frequency: 'monthly',
  nextDueOn: today(),
  note: null,
})
/** With one person */
const sharing = ({ id }: { id: number }, manage = false) => ({
  everyone: false,
  people: [{ userId: id, shared: true, manage }],
})

const CANNOT_MANAGE = 'You cannot change this loan. Whoever added it can let you manage it'

const paying = (account: Account) => ({
  dueOn: today(),
  amount: 500,
  date: today(),
  fromAccountId: account.id,
})

/** The rows are taken back, but the files that were stored are not */
const removeStored = () => rm(attachmentsPath(), { recursive: true, force: true })

async function refusal(write: () => Promise<unknown>) {
  try {
    await write()
  } catch (error) {
    return error as Error & { field?: string; constraint?: string }
  }
  throw new Error('Expected a refusal')
}

async function messageOf(write: () => Promise<unknown>) {
  const { message } = await refusal(write)
  return message
}

/** All rows that a write could touch */
async function stored() {
  const tables = [
    ...['transactions', 'loans', 'attachments', 'accounts', 'account_permissions'],
    ...['scheduled_items', 'scheduled_payments', 'loan_shares'],
  ]
  const rows = []
  for (const table of tables) rows.push(await db.from(table).select('*').orderBy('id'))

  return rows
}

/**
 * Two members of one household. The account that everything is about belongs to
 * "owner", who has recorded something of each kind on it. "guest" gets rights.
 */
async function home() {
  const owner = await createPerson({ fullName: 'Owner' })
  const guest = await createPerson({ fullName: 'Guest' })
  const cash = await createAccount({
    name: 'Shared',
    type: 'cash',
    userId: owner.id,
    openingBalance: 10_000,
  })
  const food = await createCategory()
  const salary = await createCategory({ kind: 'income' })
  const asOwner = memberFor(owner)
  const lent = await createLoan({ ...lending(cash), predatesApp: false }, asOwner)
  const borrowed = await createLoan({ ...lending(cash, 'borrowed'), predatesApp: false }, asOwner)
  const unpaid = await createLoan({ ...lending(cash), predatesApp: false }, asOwner)
  const expense = await createEntry(spend(cash, food), asOwner)
  const file = await Attachment.create({
    transactionId: expense.id,
    originalName: 'a.pdf',
    mimeType: 'application/pdf',
    size: 1,
    storagePath: `not-there-${expense.id}`,
    uploadedBy: owner.id,
  })

  return {
    owner,
    guest,
    /** The account in question, with money on it */
    cash,
    /** Of the same owner, with the same rights: an empty one, and an archived one */
    spare: await createAccount({ name: 'Spare', userId: owner.id }),
    closed: await createAccount({
      name: 'Closed',
      userId: owner.id,
      archivedAt: DateTime.now(),
    }),
    food,
    salary,
    expense,
    file,
    income: await createEntry(earn(cash, salary), asOwner),
    lent: lent.loan,
    borrowed: borrowed.loan,
    /** Without repayments, so that it can be deleted */
    unpaid: unpaid.loan,
    repayment: await addRepayment(lent.loan.id, repaying(cash), asOwner),
    cost: await createScheduledItem(costing(food, cash), asOwner),
    otherCost: await createScheduledItem(costing(food, null), asOwner),
  }
}

type Home = Awaited<ReturnType<typeof home>>

/** What an action gets: the home, who acts, and things on an account of their own */
type Scene = Home & {
  by: Member
  own: Account
  ownExpense: Transaction
  /** Away from "cash", which its account "own" allows, and the other way round */
  away: Transaction
  into: Transaction
}

type Needs = 'nothing' | 'spend' | 'spend and view' | 'manage' | 'manage and view' | 'owner'

/** The rules. "nothing" is allowed for every member. */
const ALLOWS: Record<Needs, (rights: Rights, isOwner: boolean) => boolean> = {
  'nothing': () => true,
  'spend': ({ spend: can }, isOwner) => isOwner || can,
  // Without "See balance", what the owner recorded does not exist for them, but for expenses
  'spend and view': ({ spend: can, view }, isOwner) => isOwner || (can && view),
  'manage': ({ manage }, isOwner) => isOwner || manage,
  'manage and view': ({ manage, view }, isOwner) => isOwner || (manage && view),
  'owner': (_, isOwner) => isOwner,
}

const rename = { name: 'Renamed' }
const attach = (add: { tmpPath: string; name: string; size: number }[], removeIds: number[]) => ({
  add,
  removeIds,
})
/** A file that is always there */
const receipt = () => ({
  tmpPath: app.makePath('public/icons/icon-192.png'),
  name: 'a.png',
  size: 1,
})

/** Every action on an account, and what someone else than its owner needs for it */
const ACTIONS: [title: string, needs: Needs, run: (scene: Scene) => Promise<unknown>][] = [
  ['record an expense', 'spend', ({ cash, food, by }) => createEntry(spend(cash, food), by)],
  ['record an income', 'spend', ({ cash, salary, by }) => createEntry(earn(cash, salary), by)],
  ['transfer out of it', 'spend', ({ cash, own, by }) => createEntry(move(cash, own), by)],
  ['transfer into it', 'nothing', ({ cash, own, by }) => createEntry(move(own, cash), by)],

  [
    'change only the note of its expense',
    'spend',
    ({ cash, food, expense, by }) =>
      updateEntry(expense.id, { ...spend(cash, food), note: 'New' }, by),
  ],
  [
    'change its income',
    'spend and view',
    ({ cash, salary, income, by }) => updateEntry(income.id, earn(cash, salary, 7), by),
  ],
  [
    'change a transfer out of it',
    'spend',
    ({ cash, own, away, by }) => updateEntry(away.id, move(cash, own, 7), by),
  ],
  [
    'change a transfer into it',
    'nothing',
    ({ cash, own, into, by }) => updateEntry(into.id, move(own, cash, 7), by),
  ],
  [
    'move its expense to an own account',
    'spend',
    ({ own, food, expense, by }) => updateEntry(expense.id, spend(own, food), by),
  ],
  [
    'move an own expense onto it',
    'spend',
    ({ cash, food, ownExpense, by }) => updateEntry(ownExpense.id, spend(cash, food), by),
  ],
  [
    'turn an own expense into its income',
    'spend',
    ({ cash, salary, ownExpense, by }) => updateEntry(ownExpense.id, earn(cash, salary), by),
  ],
  [
    'turn its expense into a transfer to it',
    'spend',
    ({ cash, own, expense, by }) => updateEntry(expense.id, move(own, cash), by),
  ],

  ['delete its expense', 'spend', ({ expense, by }) => deleteEntry(expense.id, by)],
  ['delete its income', 'spend and view', ({ income, by }) => deleteEntry(income.id, by)],
  ['delete a transfer out of it', 'spend', ({ away, by }) => deleteEntry(away.id, by)],
  ['delete a transfer into it', 'nothing', ({ into, by }) => deleteEntry(into.id, by)],

  [
    'lend from it',
    'spend',
    ({ cash, by }) => createLoan({ ...lending(cash), predatesApp: false }, by),
  ],
  [
    'borrow into it',
    'spend',
    ({ cash, by }) => createLoan({ ...lending(cash, 'borrowed'), predatesApp: false }, by),
  ],
  // No right on an account is enough for these, see "Loans, every action"
  [
    'change who its loan is with',
    'owner',
    ({ cash, lent, by }) => updateLoan(lent.id, { ...lending(cash), person: 'Karim' }, by),
  ],
  [
    'move its loan to an own account',
    'owner',
    ({ own, lent, by }) => updateLoan(lent.id, lending(own), by),
  ],
  ['delete its loan', 'owner', ({ unpaid, by }) => deleteLoan(unpaid.id, by)],
  [
    'receive a repayment on it',
    'spend and view',
    ({ cash, lent, by }) => addRepayment(lent.id, repaying(cash), by),
  ],
  [
    'repay from it',
    'spend and view',
    ({ cash, borrowed, by }) => addRepayment(borrowed.id, repaying(cash), by),
  ],
  [
    'change a repayment on it',
    'spend and view',
    ({ cash, repayment, by }) => updateRepayment(repayment.id, repaying(cash, 20), by),
  ],
  [
    'move a repayment on it to an own account',
    'spend and view',
    ({ own, repayment, by }) => updateRepayment(repayment.id, repaying(own), by),
  ],
  [
    'delete a repayment on it',
    'spend and view',
    ({ repayment, by }) => deleteRepayment(repayment.id, by),
  ],

  [
    'plan a cost with it',
    'spend',
    ({ cash, food, by }) => createScheduledItem(costing(food, cash), by),
  ],
  [
    'set it on a cost',
    'spend',
    ({ cash, food, otherCost, by }) => updateScheduledItem(otherCost.id, costing(food, cash), by),
  ],
  [
    'change a cost that has it',
    'nothing',
    ({ cash, food, cost, by }) =>
      updateScheduledItem(cost.id, { ...costing(food, cash), amount: 7 }, by),
  ],
  [
    'take it off a cost',
    'nothing',
    ({ food, cost, by }) => updateScheduledItem(cost.id, costing(food, null), by),
  ],
  ['delete a cost that has it', 'nothing', ({ cost, by }) => deleteScheduledItem(cost.id, by)],
  ['pay a cost from it', 'spend', ({ cash, cost, by }) => markPaid(cost.id, paying(cash), by)],
  [
    'pay a cost that has it from an own account',
    'nothing',
    ({ own, cost, by }) => markPaid(cost.id, paying(own), by),
  ],

  // As the entry form does, and with a write that checks nothing by itself
  [
    'attach a file to its expense',
    'spend',
    ({ cash, food, expense, by }) =>
      saveWithAttachments(
        (client) => updateEntry(expense.id, spend(cash, food), by, { client }),
        attach([receipt()], []),
        by
      ),
  ],
  [
    'attach a file without changing its expense',
    'spend',
    ({ expense, by }) => saveWithAttachments(async () => expense, attach([receipt()], []), by),
  ],
  [
    'remove a file without changing its expense',
    'spend',
    ({ expense, file, by }) => saveWithAttachments(async () => expense, attach([], [file.id]), by),
  ],

  [
    'count its cash',
    'manage and view',
    ({ cash, by }) => countCash({ accountId: cash.id, countedAmount: 1 }, by),
  ],
  ['change it', 'manage', ({ cash, by }) => updateAccount(cash.id, rename, by)],
  ['archive it', 'manage', ({ spare, by }) => archiveAccount(spare.id, by)],
  ['restore it', 'manage', ({ closed, by }) => restoreAccount(closed.id, by)],
  ['delete it', 'owner', ({ spare, by }) => deleteAccount(spare.id, by)],
  [
    'change who may use it',
    'owner',
    ({ cash, owner, guest, by }) =>
      setAccess(cash.id, by.id === owner.id ? guest.id : owner.id, { ...NOTHING, spend: true }, by),
  ],
]

/** The home, with things of the person who acts */
async function sceneFor(all: Home, person: User): Promise<Scene> {
  const own = await createAccount({ name: 'Own', userId: person.id, openingBalance: 5_000 })
  const row = { date: today(), createdBy: all.owner.id }

  return {
    ...all,
    by: memberFor(person),
    own,
    ownExpense: await createEntry(spend(own, all.food), memberFor(person)),
    away: await insertEntry({
      ...row,
      type: 'transfer',
      amount: 5,
      fromAccountId: all.cash.id,
      toAccountId: own.id,
    }),
    into: await insertEntry({
      ...row,
      type: 'transfer',
      amount: 5,
      fromAccountId: own.id,
      toAccountId: all.cash.id,
    }),
  }
}

async function giveAll({ cash, spare, closed }: Home, person: User, rights: Rights) {
  for (const account of [cash, spare, closed]) await giveAccess(account, person, rights)
}

/** Runs something and takes back all that it stored. Needs a global transaction. */
async function takingBack(run: () => Promise<void>) {
  await db.rawQuery('savepoint attempt')
  try {
    await run()
  } finally {
    await db.rawQuery('rollback to savepoint attempt')
    await db.rawQuery('release savepoint attempt')
  }
}

const MISSING = 'This account does not exist'
const isPrivateTo = (rights: Rights | null) => !rights || !Object.values(rights).some(Boolean)

const named = (rights: Rights) =>
  Object.entries(rights)
    .filter(([, on]) => on)
    .map(([name]) => name)
    .join(' + ') || 'no rights'

test.group('Account access, every action', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.timeout(20_000)
  group.teardown(removeStored)

  for (const [title, needs, run] of ACTIONS) {
    test(`to ${title} takes: ${needs}`, async ({ assert }) => {
      const all = await home()
      const people = [
        { who: 'the owner', person: all.owner, rights: NOTHING, isOwner: true },
        { who: 'without a row', person: all.guest, rights: null, isOwner: false },
        ...COMBINATIONS.map((rights) => ({
          who: named(rights),
          person: all.guest,
          rights,
          isOwner: false,
        })),
      ]

      for (const { who, person, rights, isOwner } of people) {
        await takingBack(async () => {
          if (rights && !isOwner) await giveAll(all, person, rights)
          const scene = await sceneFor(all, person)
          const before = await stored()

          if (ALLOWS[needs](rights ?? NOTHING, isOwner)) {
            await run(scene)
            assert.notDeepEqual(await stored(), before, who)
            return
          }

          const error = await refusal(() => run(scene))
          assert.deepEqual(await stored(), before, who)
          if (!isOwner && isPrivateTo(rights)) {
            for (const { name } of [all.cash, all.spare, all.closed]) {
              assert.notInclude(error.message, `"${name}"`, who)
            }
            // As for an account that is not there
            if (error.message === 'Row not found') return
          }
          assert.match(
            error.name,
            /^(Ledger|Loan|ScheduledItem|Attachment|Account|Access)Exception$/
          )
          assert.isString(error.field, who)
          // Also no digits, as they could be an amount
          assert.notMatch(error.message, /[৳\d]/, who)
        })
      }
    })
  }

  test('refuses what they cannot see exactly like what does not exist', async ({ assert }) => {
    const all = await home()
    const { cash, own, food, salary, income, lent, borrowed, repayment, by } = await sceneFor(
      all,
      all.guest
    )
    const { opening } = await createLoan(
      { ...lending(cash), predatesApp: false },
      memberFor(all.owner)
    )
    const missing = 2_147_483_000
    const file = (entryId: number) =>
      Attachment.create({
        transactionId: entryId,
        originalName: 'a.pdf',
        mimeType: 'application/pdf',
        size: 1,
        storagePath: `not-there-${entryId}`,
        uploadedBy: all.owner.id,
      })
    const { id: hiddenFile } = await file(income.id)
    const mine = await createEntry(spend(own, food), by)
    const outcome = async (write: () => Promise<unknown>) => {
      let answer = 'done'
      await takingBack(async () => {
        const { message, field, name } = await write().then(
          () => ({ message: 'done', field: '', name: '' }),
          (error) => error
        )
        answer = `${name} ${field} ${message}`
      })
      return answer
    }

    for (const rights of [null, { spend: true }, { spend: true, manage: true }]) {
      if (rights) await giveAccess(cash, all.guest, rights)
      for (const [id, write] of [
        [income.id, (it: number) => updateEntry(it, earn(cash, salary), by)],
        // Also when the new values are wrong, which would be said about one that is there
        [income.id, (it: number) => updateEntry(it, earn(cash, food), by)],
        [income.id, (it: number) => deleteEntry(it, by)],
        [opening!.id, (it: number) => updateEntry(it, spend(own, food), by)],
        [repayment.id, (it: number) => deleteEntry(it, by)],
        [lent.id, (it: number) => updateLoan(it, lending(own), by)],
        [lent.id, (it: number) => updateLoan(it, lending(null), by)],
        [lent.id, (it: number) => deleteLoan(it, by)],
        [lent.id, (it: number) => setSharing(it, { everyone: true, people: [] }, by)],
        // Also when the people are wrong
        [lent.id, (it: number) => setSharing(it, sharing({ id: 0 }), by)],
        [lent.id, (it: number) => addRepayment(it, repaying(own, 991), by)],
        [borrowed.id, (it: number) => addRepayment(it, repaying(cash, 1), by)],
        [repayment.id, (it: number) => updateRepayment(it, repaying(own), by)],
        [repayment.id, (it: number) => deleteRepayment(it, by)],
        [hiddenFile, (it: number) => saveWithAttachments(async () => mine, attach([], [it]), by)],
      ] as const) {
        assert.equal(await outcome(() => write(id)), await outcome(() => write(missing)))
      }
    }
  })

  test('shows a refusal on the field that is wrong', async ({ assert }) => {
    const all = await home()
    const scene = await sceneFor(all, all.guest)
    const { cash, own, food, salary, by } = scene
    const loan = { ...lending(own), predatesApp: false }
    const mine = await createLoan(loan, by)
    const myRepayment = await addRepayment(mine.loan.id, repaying(own), by)

    // With and without "See balance", which decides whether it is there at all
    await giveAccess(cash, all.guest, { view: true })
    await check()
    const renaming = await refusal(() => updateAccount(cash.id, rename, by))
    assert.equal(renaming.field, 'account')
    await giveAccess(cash, all.guest, NOTHING)
    await check()

    // A choice in the form, or the entry itself when it is not theirs to change
    async function check() {
      for (const [field, write] of [
        ['fromAccountId', () => createEntry(spend(cash, food), by)],
        ['toAccountId', () => createEntry(earn(cash, salary), by)],
        ['fromAccountId', () => updateEntry(scene.ownExpense.id, spend(cash, food), by)],
        ['entry', () => updateEntry(all.expense.id, spend(own, food), by)],
        ['entry', () => deleteEntry(all.expense.id, by)],
        ['accountId', () => createLoan({ ...loan, accountId: cash.id }, by)],
        ['accountId', () => updateLoan(mine.loan.id, lending(cash), by)],
        ['entry', () => updateEntry(all.income.id, earn(own, salary), by)],
        ['loan', () => updateLoan(all.lent.id, lending(own), by)],
        ['loan', () => deleteLoan(all.unpaid.id, by)],
        ['accountId', () => addRepayment(mine.loan.id, repaying(cash), by)],
        ['accountId', () => updateRepayment(myRepayment.id, repaying(cash), by)],
        ['repayment', () => updateRepayment(all.repayment.id, repaying(own), by)],
        ['repayment', () => deleteRepayment(all.repayment.id, by)],
        ['accountId', () => createScheduledItem(costing(food, cash), by)],
        ['fromAccountId', () => markPaid(all.cost.id, paying(cash), by)],
        ['accountId', () => countCash({ accountId: cash.id, countedAmount: 1 }, by)],
      ] as const) {
        const error = await refusal(write)
        assert.equal(error.field, field, String(write))
      }
    }
  })
})

/** How someone stands to a loan that was made from the account of the owner */
type Standing =
  | 'nothing'
  | 'shared'
  | 'manage'
  | 'everyone'
  | 'everyone, and manage'
  | 'added it'
  | 'owner of the account'

const STANDINGS: Standing[] = [
  ...(['nothing', 'shared', 'manage', 'everyone', 'everyone, and manage'] as const),
  ...(['added it', 'owner of the account'] as const),
]

type LoanScene = {
  by: Member
  loan: Loan
  /** With a repayment on the account, by whoever did not add the loan */
  repaid: Loan
  repayment: Transaction
  /** The account of the loans, null if they are from before the app */
  account: Account | null
  /** Of whoever acts */
  own: Account
  cash: Account
}

type LoanNeeds = { manage?: boolean; spend?: boolean }

/** Every action on a loan. All of them need to see it, and "spend" is on its account. */
const LOAN_ACTIONS: [
  title: string,
  needs: LoanNeeds,
  run: (scene: LoanScene) => Promise<unknown>,
][] = [
  [
    'change its details',
    { manage: true },
    ({ loan, account, by }) =>
      updateLoan(
        loan.id,
        { ...lending(account), person: 'Karim', dueOn: today(), note: 'New' },
        by
      ),
  ],
  [
    'change its amount',
    { manage: true, spend: true },
    ({ loan, account, by }) => updateLoan(loan.id, { ...lending(account), amount: 900 }, by),
  ],
  [
    'change its date',
    { manage: true, spend: true },
    ({ loan, account, by }) =>
      updateLoan(loan.id, { ...lending(account), date: addDays(today(), -1) }, by),
  ],
  [
    'change its direction',
    { manage: true, spend: true },
    ({ loan, account, by }) => updateLoan(loan.id, lending(account, 'borrowed'), by),
  ],
  ['delete it', { manage: true, spend: true }, ({ loan, by }) => deleteLoan(loan.id, by)],
  [
    'change who it is shared with',
    { manage: true },
    async ({ loan, by }) => {
      const { sharedWithEveryone } = await Loan.findOrFail(loan.id)
      const other = await createPerson()
      await setSharing(loan.id, { ...sharing(other), everyone: !sharedWithEveryone }, by)
    },
  ],
  [
    'repay it on an own account',
    {},
    ({ loan, own, by }) => addRepayment(loan.id, repaying(own), by),
  ],
  [
    'repay it on the account',
    { spend: true },
    ({ loan, cash, by }) => addRepayment(loan.id, repaying(cash), by),
  ],
  [
    'change a repayment on the account',
    { spend: true },
    ({ repayment, cash, by }) => updateRepayment(repayment.id, repaying(cash, 20), by),
  ],
  [
    'delete a repayment on the account',
    { spend: true },
    ({ repayment, by }) => deleteRepayment(repayment.id, by),
  ],
]

/** Only for a loan with an opening entry, which could have files */
const OPENING_ACTIONS: typeof LOAN_ACTIONS = [
  [
    'move it to an own account',
    { manage: true, spend: true },
    ({ loan, own, by }) => updateLoan(loan.id, lending(own), by),
  ],
  [
    'attach a file to it',
    { manage: true, spend: true },
    ({ loan, account, by }) =>
      saveWithAttachments(
        async (client) => {
          const saved = await updateLoan(loan.id, lending(account), by, { client })
          return saved.opening!
        },
        attach([receipt()], []),
        by
      ),
  ],
]

test.group('Loans, every action', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.timeout(60_000)
  group.teardown(removeStored)

  /** Two loans of one kind, which "by" stands to in this way, with these rights on "cash" */
  async function loansFor(
    { owner, guest, cash }: Home,
    standing: Standing,
    rights: Rights,
    predatesApp: boolean
  ): Promise<LoanScene> {
    const isOwner = standing === 'owner of the account'
    const guestAdds = isOwner || standing === 'added it'
    const [adder, other] = guestAdds ? [guest, owner] : [owner, guest]
    const account = predatesApp ? null : cash
    await giveAccess(cash, guest, { spend: true })
    const add = async () => {
      const { loan } = await createLoan({ ...lending(account), predatesApp }, memberFor(adder))
      if (!guestAdds && standing !== 'nothing') {
        const people = sharing(guest, standing.endsWith('manage'))
        await setSharing(
          loan.id,
          { ...people, everyone: standing.startsWith('everyone') },
          memberFor(adder)
        )
      }
      return loan
    }
    const [loan, repaid] = [await add(), await add()]
    const repayment = await addRepayment(repaid.id, repaying(cash), memberFor(adder))
    await giveAccess(cash, guest, rights)
    const by = isOwner ? other : guest

    return {
      ...{ by: memberFor(by), loan, repaid, repayment, account, cash },
      own: await createAccount({ name: 'Own', userId: by.id, openingBalance: 5_000 }),
    }
  }

  for (const predatesApp of [false, true]) {
    const actions = predatesApp ? LOAN_ACTIONS : [...LOAN_ACTIONS, ...OPENING_ACTIONS]
    // Nobody owns the account of a loan that has none
    const standings = STANDINGS.filter((one) => !predatesApp || one !== 'owner of the account')

    for (const standing of standings) {
      const kind = predatesApp ? 'a loan from before the app' : 'a loan'
      test(`on ${kind}, for someone with: ${standing}`, async ({ assert }) => {
        const all = await home()
        const isOwner = standing === 'owner of the account'
        const mayManage = ['manage', 'added it', 'owner'].some((one) => standing.includes(one))

        for (const rights of isOwner ? [NOTHING] : COMBINATIONS) {
          const [canView, canSpend] = [isOwner || rights.view, isOwner || rights.spend]
          const sees = standing !== 'nothing' || (canView && !predatesApp)
          const allowed = ({ manage, spend: spends }: LoanNeeds) =>
            sees && (!manage || mayManage) && (!spends || canSpend)

          await takingBack(async () => {
            const scene = await loansFor(all, standing, rights, predatesApp)
            const { by, loan } = scene
            const saved = await Loan.findOrFail(loan.id)
            assert.equal(await canSeeLoan(by, saved), sees)
            assert.equal(await canManageLoan(by, saved), mayManage)
            const found = await findLoan(by, loan.id)
            assert.equal(found !== null, sees)
            const viewers = await viewersOfLoan(saved, db.connection())
            assert.equal(viewers.includes(by.id), sees)
            // Only those who can manage it learn who it is shared with
            if (found) {
              assert.equal(found.manage, mayManage)
              assert.equal(sharingOf(found) !== null, mayManage)
            }
            const may = found && loanActions(found, changeableEntries(found.entries))
            const money = allowed({ manage: true, spend: !predatesApp })
            if (may) {
              const manage = allowed({ manage: true })
              assert.deepEqual(may, { change: manage, money, delete: money, share: manage })
            }

            for (const [title, needs, run] of actions) {
              const who = `${title}: ${standing}, ${named(rights)}`
              // One from before the app is itself on no account, but its repayments are
              const isFree = predatesApp && needs.manage
              await takingBack(async () => {
                const before = await stored()
                if (allowed(isFree ? { manage: true } : needs)) {
                  await run(scene)
                  assert.notDeepEqual(await stored(), before, who)
                  return
                }

                const { message } = await refusal(() => run(scene))
                if (!sees) assert.match(message, /^This (loan|repayment) no longer exists$/, who)
                else if (needs.manage && !mayManage) assert.equal(message, CANNOT_MANAGE, who)
                else if (!isOwner && isPrivateTo(rights)) {
                  assert.match(
                    message,
                    /^You cannot .*(a private account|files of this entry)|^This account does not/,
                    who
                  )
                  assert.notInclude(message, '"Shared"', who)
                } else assert.match(message, /^You cannot .*("Shared"|files of this entry)/, who)
                assert.deepEqual(await stored(), before, who)
              })
            }
          })
        }
      })
    }
  }
})

test.group('Account access', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('answers the same for one account and for a list', async ({ assert }) => {
    const { owner, guest, cash } = await home()
    const viewable = async (member: Member) => {
      const rows: { id: number }[] = await viewableAccountIds(member)
      return rows.some(({ id }) => id === cash.id)
    }

    for (const rights of COMBINATIONS) {
      await giveAccess(cash, guest, rights)
      const access = await accessTo(memberFor(guest), [cash.id, null, undefined, 0, 2 ** 40])
      assert.deepEqual([...access], [[cash.id, { ...rights, owner: false }]])
      assert.equal(await viewable(memberFor(guest)), rights.view)
    }
    const access = await accessTo(memberFor(owner), [cash.id])
    assert.deepEqual(access.get(cash.id), { view: true, spend: true, manage: true, owner: true })
    assert.isTrue(await viewable(memberFor(owner)))
  })

  test('tells whether there is any account to add expenses to', async ({ assert }) => {
    const { owner, guest, cash } = await home()
    await Account.query().where('userId', guest.id).delete()

    for (const rights of COMBINATIONS) {
      await giveAccess(cash, guest, rights)
      assert.equal(await canSpendFromAny(memberFor(guest)), rights.spend, JSON.stringify(rights))
    }
    assert.isTrue(await canSpendFromAny(memberFor(owner)))

    // An archived one is no choice in a form
    await giveAccess(cash, guest, { ...NOTHING, spend: true })
    await Account.query().where('userId', owner.id).update({ archivedAt: DateTime.now() })
    assert.isFalse(await canSpendFromAny(memberFor(guest)))
  })

  test('replaces what was given, and keeps no row for nothing', async ({ assert }) => {
    const { owner, guest, cash } = await home()
    const rows = async () => {
      const found = await AccountPermission.all()
      return found.map(({ accountId, ownerId, householdId, userId, ...row }) => [
        [accountId, ownerId, householdId, userId],
        [row.$attributes.canView, row.$attributes.canSpend, row.$attributes.canManage],
      ])
    }
    const key = [cash.id, owner.id, owner.currentHouseholdId, guest.id]
    const give = (rights: Partial<Rights>) =>
      setAccess(cash.id, guest.id, { ...NOTHING, ...rights }, memberFor(owner))

    await give({ view: true, spend: true })
    assert.deepEqual(await rows(), [[key, [true, true, false]]])
    await give({ manage: true })
    assert.deepEqual(await rows(), [[key, [false, false, true]]])
    await give({})
    assert.deepEqual(await rows(), [])
    await give({})
    assert.deepEqual(await rows(), [])
  })

  test('is given only by the owner, and only to another member', async ({ assert }) => {
    const { owner, guest, cash } = await home()
    const { owner: outsider, household } = await createOtherHousehold()
    const theirs = await createAccount({ userId: outsider.id })
    const all = { view: true, spend: true, manage: true }
    await giveAccess(cash, guest, all)

    for (const [field, message, write] of [
      ['account', /Only its owner/, () => setAccess(cash.id, guest.id, all, memberFor(guest))],
      ['account', /Only its owner/, () => setAccess(cash.id, owner.id, all, memberFor(guest))],
      ['person', /your own account/, () => setAccess(cash.id, owner.id, all, memberFor(owner))],
      ['person', /not in this/, () => setAccess(cash.id, outsider.id, all, memberFor(owner))],
      ['person', /not in this/, () => setAccess(cash.id, 2_147_483_647, all, memberFor(owner))],
      ['person', /not in this/, () => setAccess(cash.id, 2 ** 40, all, memberFor(owner))],
    ] as const) {
      const error = await refusal(write)
      assert.instanceOf(error, AccessException)
      assert.equal(error.field, field)
      assert.match(error.message, message)
    }
    // As for one that does not exist
    for (const id of [theirs.id, 2_147_483_647, 0, 2 ** 40]) {
      const error = await refusal(() => setAccess(id, guest.id, all, memberFor(owner)))
      assert.equal(error.message, 'Row not found')
    }
    // Nor for one's own account through a household one is not in
    const elsewhere = { id: owner.id, householdId: household.id }
    const error = await refusal(() => setAccess(cash.id, outsider.id, all, elsewhere))
    assert.equal(error.message, 'Row not found')
    assert.lengthOf(await AccountPermission.all(), 1)
  })

  test('counts only in the household it was given in, also when both are in both', async ({
    assert,
  }) => {
    const { owner, guest, cash, food, expense } = await home()
    const [inHome, guestInHome] = [memberFor(owner), memberFor(guest)]
    const { household } = await createOtherHousehold()
    await enter(owner, household)
    await enter(guest, household)
    const inOther = memberFor(guest)
    const otherFood = await createCategory({ householdId: household.id })
    await setAccess(cash.id, guest.id, { view: true, spend: true, manage: true }, inHome)

    const access = await accessTo(inOther, [cash.id])
    assert.deepEqual(access.get(cash.id), { ...NOTHING, owner: false })
    const viewable: { id: number }[] = await viewableAccountIds(inOther)
    assert.notInclude(
      viewable.map(({ id }) => id),
      cash.id
    )
    for (const write of [
      () => createEntry(spend(cash, otherFood), inOther),
      () => updateAccount(cash.id, rename, inOther),
      () => countCash({ accountId: cash.id, countedAmount: 1 }, inOther),
      () => createScheduledItem(costing(otherFood, cash), inOther),
      () => createLoan({ ...lending(cash), predatesApp: false }, inOther),
    ]) {
      assert.include([MISSING, 'Row not found'], await messageOf(write))
    }
    const gone = await refusal(() => deleteEntry(expense.id, inOther))
    assert.equal(gone.message, 'This entry no longer exists')

    await createEntry(spend(cash, food), guestInHome)
    // Taking it away in one leaves the other alone
    await setAccess(cash.id, guest.id, { ...NOTHING, spend: true }, memberFor(owner))
    await setAccess(cash.id, guest.id, NOTHING, inHome)
    await createEntry(spend(cash, otherFood), inOther)
    assert.equal(await messageOf(() => createEntry(spend(cash, food), guestInHome)), MISSING)
  })

  test('whoever recorded something has no right to it by that', async ({ assert }) => {
    const { owner, guest, cash, food } = await home()
    const by = memberFor(guest)
    await giveAccess(cash, guest, { spend: true })
    const entry = await createEntry(spend(cash, food), by)
    const { loan, opening } = await createLoan({ ...lending(cash), predatesApp: false }, by)
    const repayment = await addRepayment(loan.id, repaying(cash), by)
    const cost = await createScheduledItem(costing(food, cash), by)
    await giveAccess(cash, guest, NOTHING)
    const before = await stored()

    for (const write of [
      () => updateEntry(entry.id, spend(cash, food), by),
      () => deleteEntry(entry.id, by),
      () => updateLoan(loan.id, { ...lending(cash), amount: 900 }, by),
      () => deleteLoan(loan.id, by),
      () => updateRepayment(repayment.id, repaying(cash), by),
      () => deleteRepayment(repayment.id, by),
      () => markPaid(cost.id, paying(cash), by),
      () => saveWithAttachments(async () => opening!, attach([receipt()], []), by),
    ]) {
      const message = await messageOf(write)
      assert.match(message, /^You cannot|^This account does not exist$/)
      assert.notInclude(message, '"Shared"')
    }
    assert.deepEqual(await stored(), before)
    // But the loan is theirs, and this changes no balance
    await updateLoan(loan.id, { ...lending(cash), person: 'Karim' }, by)
    // The owner can, whoever recorded it
    await deleteEntry(entry.id, memberFor(owner))
  })

  test('deleting a loan needs the accounts of all its entries', async ({ assert }) => {
    const { owner, guest, cash } = await home()
    const other = await createAccount({ name: 'Other', userId: owner.id })
    const { loan } = await createLoan({ ...lending(cash), predatesApp: false }, memberFor(owner))
    await addRepayment(loan.id, repaying(other), memberFor(owner))
    await setSharing(loan.id, sharing(guest, true), memberFor(owner))
    await giveAccess(cash, guest, { spend: true, view: true })

    const deleting = () => messageOf(() => deleteLoan(loan.id, memberFor(guest)))
    assert.match(await deleting(), /^You cannot .* a private account$/)
    await giveAccess(other, guest, { view: true })
    assert.match(await deleting(), /^You cannot .* "Other"/)

    await giveAccess(other, guest, { spend: true })
    const { message } = await refusal(() => deleteLoan(loan.id, memberFor(guest)))
    assert.equal(message, 'Delete the repayments first')
  })

  test('a loan from before the app is only for whoever added it until it is shared', async ({
    assert,
  }) => {
    const { owner, guest, cash } = await home()
    const old = { ...lending(null), predatesApp: true }
    const { loan } = await createLoan(old, memberFor(owner))
    await giveAccess(cash, guest, { view: true, spend: true, manage: true })

    // Also not once it has an entry on an account whose balance they see
    const entry = await addRepayment(loan.id, repaying(cash), memberFor(owner))
    for (const [field, write] of [
      ['loan', () => updateLoan(loan.id, lending(null), memberFor(guest))],
      ['loan', () => deleteLoan(loan.id, memberFor(guest))],
      ['loan', () => addRepayment(loan.id, repaying(cash), memberFor(guest))],
      ['repayment', () => updateRepayment(entry.id, repaying(cash), memberFor(guest))],
      ['repayment', () => deleteRepayment(entry.id, memberFor(guest))],
    ] as const) {
      const error = await refusal(write)
      assert.equal(error.field, field)
      assert.equal(error.message, `This ${field} no longer exists`)
    }
    await setSharing(loan.id, sharing(guest, true), memberFor(owner))
    await updateLoan(loan.id, { ...lending(null), amount: 900 }, memberFor(guest))
    await deleteRepayment(entry.id, memberFor(owner))
    await updateLoan(loan.id, { ...lending(null), person: 'Karim' }, memberFor(owner))
    await deleteLoan(loan.id, memberFor(owner))
    assert.isNull(await Loan.find(loan.id))
  })
})

test.group('Account access, what stays hidden', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('nobody finds the opening balance or credit limit by guessing', async ({ assert }) => {
    const { owner, guest, cash } = await home()
    const visa = await createAccount({
      ...cardFields,
      name: 'Visa',
      userId: owner.id,
      openingBalance: -4_000,
      creditLimit: 9_000,
    })
    await giveAccess(cash, guest, { spend: true, manage: true })
    await giveAccess(visa, guest, { spend: true, manage: true })

    const outcome = async (account: Account, input: Partial<AccountInput>) => {
      await updateAccount(account.id, { name: account.name, ...input }, memberFor(guest))
      await account.refresh()
      const { updatedAt, ...columns } = account.$attributes
      return columns
    }
    const days = { statementDay: 3, dueDay: 4 }

    // Missing, right, wrong, and one that the database would refuse
    for (const openingBalance of [undefined, 10_000, 0, -5, 2 ** 60]) {
      const found = await outcome(cash, { openingBalance })
      assert.equal(found.openingBalance, 10_000)
      assert.deepEqual(found, await outcome(cash, {}))
    }
    for (const figures of [
      {},
      { amountOwed: 4_000, creditLimit: 9_000 },
      { amountOwed: 1, creditLimit: 1 },
      { amountOwed: -1, creditLimit: -1 },
    ]) {
      const found = await outcome(visa, { ...days, ...figures })
      assert.include(found, { openingBalance: -4_000, creditLimit: 9_000, ...days })
    }

    // With "See balance" they can be changed, and are left alone when missing
    await giveAccess(visa, guest, { view: true, manage: true })
    const seen = await outcome(visa, { ...days, amountOwed: 5_000 })
    assert.include(seen, { openingBalance: -5_000, creditLimit: 9_000 })
    const more = await outcome(visa, { ...days, creditLimit: 8_000 })
    assert.include(more, { openingBalance: -5_000, creditLimit: 8_000 })
  })

  test('a count says the same whatever was counted', async ({ assert }) => {
    const { guest, cash } = await home()
    await giveAccess(cash, guest, { spend: true, manage: true })
    const messages = new Set<string>()

    // 9,010 is right: 10,000 with 2,000 lent, 1,000 borrowed, 100 spent and earned, 10 repaid
    for (const countedAmount of [9_010, 9_009, 0, 1]) {
      const { message } = await refusal(() =>
        countCash({ accountId: cash.id, countedAmount }, memberFor(guest))
      )
      messages.add(message)
    }

    assert.deepEqual(
      [...messages],
      ['You cannot count "Shared", because you cannot see its balance']
    )
  })

  test('an account that is not empty is not archived, without its amount', async ({ assert }) => {
    const { guest, cash } = await home()
    await giveAccess(cash, guest, { manage: true })

    const { message } = await refusal(() => archiveAccount(cash.id, memberFor(guest)))

    assert.equal(message, 'Move or spend the remaining balance first')
  })

  test('warns about an archived account only people who see its balance', async ({ assert }) => {
    const { owner, guest, cash } = await home()
    await cash.merge({ archivedAt: DateTime.now() }).save()

    for (const rights of COMBINATIONS) {
      await giveAccess(cash, guest, rights)
      const warnings = await archivedBalanceWarnings(memberFor(guest), [cash.id])
      assert.lengthOf(warnings, rights.view ? 1 : 0)
    }
    assert.lengthOf(await archivedBalanceWarnings(memberFor(owner), [cash.id]), 1)
  })

  test('a loan does not exist for people who may not see it, whatever they try', async ({
    assert,
  }) => {
    const { owner, guest, cash, lent } = await home()
    const by = memberFor(guest)
    // 1,000 lent and 10 repaid
    const tooMuch = () => addRepayment(lent.id, repaying(cash, 991), memberFor(guest))
    const tooLittle = () => updateLoan(lent.id, { ...lending(cash), amount: 9 }, memberFor(guest))
    const messages = async () => [await messageOf(tooMuch), await messageOf(tooLittle)]

    const gone = ['This loan no longer exists', 'This loan no longer exists']
    assert.deepEqual(await messages(), gone)
    await giveAccess(cash, guest, { spend: true, manage: true })
    assert.deepEqual(await messages(), gone)
    // Nor does an amount that would fit tell anything
    assert.equal(await messageOf(() => addRepayment(lent.id, repaying(cash, 1), by)), gone[0])

    await giveAccess(cash, guest, { spend: true, view: true })
    assert.match(await messageOf(tooMuch), /^Only ৳9\.90 is still owed/)
    await addRepayment(lent.id, repaying(cash, 990), by)
    assert.match(await messageOf(tooMuch), /already repaid in full/)
    // Said before anything about the amount
    assert.equal(await messageOf(tooLittle), CANNOT_MANAGE)
    await setSharing(lent.id, sharing(guest, true), memberFor(owner))
    assert.match(await messageOf(tooLittle), /^৳10\.00 has been repaid already/)
  })

  test('says who may see an entry and a loan', async ({ assert }) => {
    const all = await home()
    const { owner, guest, cash, expense, income, repayment, lent } = all
    const by = memberFor(guest)
    const { away } = await sceneFor(all, guest)
    const own = await createLoan({ ...lending(null), predatesApp: true }, memberFor(owner))
    await addRepayment(own.loan.id, repaying(cash), memberFor(owner))
    const seen = async (member: Member) => [
      await canSeeEntry(member, expense),
      await canSeeEntry(member, income),
      await canSeeEntry(member, repayment),
      // Into an account of the guest
      await canSeeEntry(member, away),
      await canSeeLoan(member, lent),
      // From before the app
      await canSeeLoan(member, own.loan),
    ]

    assert.deepEqual(await seen(memberFor(owner)), [true, true, true, true, true, true])
    assert.deepEqual(await seen(by), [true, false, false, true, false, false])
    await giveAccess(cash, guest, { spend: true, manage: true })
    assert.deepEqual(await seen(by), [true, false, false, true, false, false])
    await giveAccess(cash, guest, { view: true })
    assert.deepEqual(await seen(by), [true, true, true, true, true, false])
    // What one recorded oneself stays
    await giveAccess(cash, guest, { spend: true })
    const earned = await createEntry(earn(cash, all.salary), by)
    assert.isTrue(await canSeeEntry(by, earned))
  })
})

test.group('Account access, in the database', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  const row = (owner: User, guest: User, cash: Account): Partial<AccountPermission> => ({
    accountId: cash.id,
    ownerId: owner.id,
    householdId: owner.currentHouseholdId!,
    userId: guest.id,
    canView: true,
    canSpend: false,
    canManage: false,
  })

  async function assertRefused(assert: Assert, constraint: string, write: () => Promise<unknown>) {
    const savepoint = await db.transaction()
    const error = await refusal(write).finally(() => savepoint.rollback())
    assert.equal(error.constraint, constraint, error.message)
  }

  test('refuses what makes no sense', async ({ assert }) => {
    const { owner, guest, cash } = await home()
    const { household, owner: outsider } = await createOtherHousehold()
    const good = row(owner, guest, cash)
    await AccountPermission.create(good)

    for (const [constraint, fields] of [
      ['account_permissions_account_id_household_id_user_id_unique', {}],
      ['account_permissions_user_member_foreign', { userId: outsider.id }],
      // The owner of the account is not in that household
      [
        'account_permissions_owner_member_foreign',
        { householdId: household.id, userId: outsider.id },
      ],
      // A member, but not the owner of this account
      ['account_permissions_account_foreign', { ownerId: guest.id, userId: owner.id }],
      ['account_permissions_not_owner_check', { userId: owner.id }],
      ['account_permissions_some_check', { canView: false }],
    ] as const) {
      await assertRefused(assert, constraint, () =>
        AccountPermission.create({ ...good, ...fields })
      )
    }
  })

  test('forgets the rights when someone leaves or the account goes', async ({ assert }) => {
    const owner = await createPerson()
    const [first, second] = [await createPerson(), await createPerson()]
    const cash = await createAccount({ userId: owner.id })
    const bank = await createAccount({ userId: second.id })
    const count = async () => {
      const rows = await AccountPermission.all()
      return rows.map(({ accountId, userId }) => [accountId, userId])
    }
    await giveAccess(cash, first, { view: true })
    await giveAccess(cash, second, { view: true })
    await giveAccess(bank, first, { view: true })
    const leave = ({ id }: User) => HouseholdMember.query().where('userId', id).delete()

    // The one who was given it
    await first.merge({ currentHouseholdId: null }).save()
    await leave(first)
    assert.deepEqual(await count(), [[cash.id, second.id]])

    // The one who gave it
    await enter(first, await Household.findOrFail(owner.currentHouseholdId!))
    await giveAccess(bank, owner, { view: true })
    await second.merge({ currentHouseholdId: null }).save()
    await leave(second)
    assert.deepEqual(await count(), [])

    const third = await createPerson()
    await giveAccess(cash, third, { view: true })
    await cash.delete()
    assert.deepEqual(await count(), [])
  })
})

/**
 * These need rows that other connections can see, so there is no transaction
 * around them and they delete their own rows.
 */
test.group('Account access, taken away during a write', (group) => {
  let all: Home
  let by: Member

  group.each.timeout(20_000)
  group.each.setup(async () => {
    all = await home()
    by = memberFor(all.guest)
    await giveAll(all, all.guest, { view: true, spend: true, manage: true })

    return async () => {
      const people = [all.owner.id, all.guest.id]
      await db.from('scheduled_items').whereIn('created_by', people).delete()
      await db.from('transactions').whereIn('created_by', people).delete()
      await db.from('loans').whereIn('created_by', people).delete()
      await db.from('accounts').whereIn('user_id', people).delete()
      await db.from('categories').whereIn('id', [all.food.id, all.salary.id]).delete()
      await removePeople(...people)
    }
  })

  /** Every kind of write that locks an account, on "cash" unless it needs another */
  const WRITES: [string, (on: Home, member: Member) => Promise<unknown>][] = [
    ['a new expense', ({ cash, food }, m) => createEntry(spend(cash, food), m)],
    ['a new income', ({ cash, salary }, m) => createEntry(earn(cash, salary), m)],
    ['a change', ({ cash, food, expense }, m) => updateEntry(expense.id, spend(cash, food, 9), m)],
    ['a deletion', ({ expense }, m) => deleteEntry(expense.id, m)],
    ['a cash count', ({ cash }, m) => countCash({ accountId: cash.id, countedAmount: 1 }, m)],
    ['a new loan', ({ cash }, m) => createLoan({ ...lending(cash), predatesApp: false }, m)],
    ['a changed loan', ({ cash, lent }, m) => updateLoan(lent.id, lending(cash), m)],
    ['a deleted loan', ({ unpaid }, m) => deleteLoan(unpaid.id, m)],
    ['a repayment', ({ cash, lent }, m) => addRepayment(lent.id, repaying(cash), m)],
    [
      'a changed repayment',
      ({ cash, repayment }, m) => updateRepayment(repayment.id, repaying(cash, 9), m),
    ],
    ['a deleted repayment', ({ repayment }, m) => deleteRepayment(repayment.id, m)],
    ['a planned cost', ({ cash, food }, m) => createScheduledItem(costing(food, cash), m)],
    ['a paid cost', ({ cash, cost }, m) => markPaid(cost.id, paying(cash), m)],
    ['a changed account', ({ cash }, m) => updateAccount(cash.id, rename, m)],
    ['an archived account', ({ spare }, m) => archiveAccount(spare.id, m)],
    ['a restored account', ({ closed }, m) => restoreAccount(closed.id, m)],
    [
      'an attached file',
      ({ cash, food, expense }, m) =>
        saveWithAttachments(
          (client) => updateEntry(expense.id, spend(cash, food), m, { client }),
          attach([receipt()], []),
          m
        ),
    ],
  ]

  const takeAway = async (client?: TransactionClientContract) => {
    for (const { id } of [all.cash, all.spare, all.closed]) {
      await setAccess(id, all.guest.id, NOTHING, memberFor(all.owner), { client })
    }
  }

  for (const [title, write] of WRITES) {
    test(`refuses ${title} that waited for it`, async ({ assert }) => {
      const removal = await db.transaction()
      try {
        await takeAway(removal)
        const before = await stored()
        // Still allowed for everyone else, as the removal is not committed
        const access = await accessTo(by, [all.cash.id])
        assert.isTrue(access.get(all.cash.id)!.spend)

        const writing = refusal(() => write(all, by))
        await waitForLocks(1)
        await removal.commit()

        const error = await writing
        // A loan of someone else is not there any more, once its account is private
        const what = title.match(/loan|repayment/)?.[0]
        const isNew = title === 'a new loan'
        if (what && !isNew) {
          const field = title === 'a repayment' ? 'loan' : what
          assert.equal(error.message, `This ${field} no longer exists`)
        } else {
          assert.match(error.message, /^You cannot|^This account does not exist$|^Row not found$/)
          // Not even its name is theirs to know any more
          assert.notMatch(error.message, /"/)
        }
        // Only the permissions are gone
        const after = await stored()
        assert.lengthOf(after[4], 0)
        assert.deepEqual(after.toSpliced(4, 1), before.toSpliced(4, 1))
      } finally {
        if (!removal.isCompleted) await removal.rollback()
      }
    })
  }

  // They still see the loan, so it is their right on the account that is missing
  for (const [title, write] of [
    [
      'a new amount',
      ({ cash, unpaid }, m) => updateLoan(unpaid.id, { ...lending(cash), amount: 9 }, m),
    ],
    ['a deletion', ({ unpaid }, m) => deleteLoan(unpaid.id, m)],
  ] as typeof WRITES) {
    test(`refuses ${title} of a loan they manage that waited for it`, async ({ assert }) => {
      await setSharing(all.unpaid.id, sharing(all.guest, true), memberFor(all.owner))
      const removal = await db.transaction()
      try {
        await takeAway(removal)
        const writing = messageOf(() => write(all, by))
        await waitForLocks(1)
        await removal.commit()

        assert.match(await writing, /^You cannot change or delete this entry/)
        const { amount } = await Loan.findOrFail(all.unpaid.id)
        assert.equal(amount, 1_000)
      } finally {
        if (!removal.isCompleted) await removal.rollback()
      }
    })
  }

  test('waits for an entry that is being saved, which stays', async ({ assert }) => {
    const saving = await db.transaction()
    try {
      const entry = await createEntry(spend(all.cash, all.food), by, { client: saving })
      const removing = takeAway()
      await waitForLocks(1)
      const access = await accessTo(by, [all.cash.id])
      assert.isTrue(access.get(all.cash.id)!.spend)

      await saving.commit()
      await removing

      assert.isNotNull(await Transaction.find(entry.id))
      const now = await accessTo(by, [all.cash.id])
      assert.isFalse(now.get(all.cash.id)!.spend)
      assert.equal(await messageOf(() => createEntry(spend(all.cash, all.food), by)), MISSING)
    } finally {
      if (!saving.isCompleted) await saving.rollback()
    }
  })

  test('an entry that waited for a right that was given is saved', async ({ assert }) => {
    await takeAway()
    const giving = await db.transaction()
    try {
      const rights = { ...NOTHING, spend: true }
      const { cash, guest, owner, food } = all
      await setAccess(cash.id, guest.id, rights, memberFor(owner), { client: giving })
      const writing = createEntry(spend(cash, food), by)
      await waitForLocks(1)
      await giving.commit()

      const entry = await writing
      assert.equal(entry.createdBy, guest.id)
    } finally {
      if (!giving.isCompleted) await giving.rollback()
    }
  })
})
