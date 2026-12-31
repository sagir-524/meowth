import Attachment from '#models/attachment'
import LimitCheck from '#models/limit_check'
import Loan from '#models/loan'
import Transaction from '#models/transaction'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import queue from '@adonisjs/queue/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { deleteAccount } from '#services/accounts/account_service'
import {
  attachmentsPath,
  removeFiles,
  saveWithAttachments,
} from '#services/attachments/attachment_service'
import { findBalance } from '#services/accounts/balance_service'
import {
  budgetOverview,
  setDefaultLimit,
  setSavingsTarget,
} from '#services/planning/budget_service'
import { addDays, currentMonth, today } from '#utils/dates'
import { countCash, createEntry, deleteEntry } from '#services/ledger/ledger_service'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  deleteRepayment,
  updateLoan,
  updateRepayment,
  type NewLoanInput,
  type RepaymentInput,
} from '#services/loans/loan_service'
import { findLoan, listLoans, loanTotals } from '#services/loans/loan_query_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import {
  categoryTotals,
  compareMonths,
  monthSeries,
  monthTotals,
} from '#services/ledger/report_service'
import {
  createAccount,
  createCategory,
  createPerson,
  giveAccess,
  waitForLocks,
} from '#tests/helpers/ledger'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type User from '#models/user'
import type Account from '#models/account'
import { removePeople, memberFor, firstMember } from '#tests/helpers/households'
import type { Member } from '#services/households/member'
import LoanException from '#exceptions/loan_exception'
import type { LoanField } from '#exceptions/loan_exception'

/** The first person, in the household that "createCategory" and "createPerson" use. Set before each test. */
let ours: Member

async function inOurHousehold() {
  ours = await firstMember()
}

type Home = { person: User; bank: Account; cash: Account }

/** The bank holds 1,00,000 paisa and cash 50,000 */
async function household(): Promise<Home> {
  const home = {
    person: await createPerson(),
    bank: await createAccount({ openingBalance: 100_000 }),
    cash: await createAccount({ type: 'cash', openingBalance: 50_000 }),
  }
  await giveAccess(home.bank, home.person, { spend: true })
  await giveAccess(home.cash, home.person, { spend: true })

  return home
}

/** 30,000 paisa lent from the bank on 10 January 2026, unless given otherwise */
const loanInput = ({ bank }: Home, fields: Partial<NewLoanInput> = {}): NewLoanInput => ({
  person: 'Rahim',
  direction: 'lent',
  amount: 30_000,
  date: '2026-01-10',
  dueOn: null,
  note: null,
  accountId: bank.id,
  predatesApp: false,
  ...fields,
})

const repay = (
  account: Account,
  amount: number,
  fields: Partial<RepaymentInput> = {}
): RepaymentInput => ({
  amount,
  date: '2026-02-01',
  accountId: account.id,
  note: null,
  ...fields,
})

const balances = async ({ bank, cash }: Home) => [
  (await findBalance(bank.id))!.balance,
  (await findBalance(cash.id))!.balance,
]

/** Repaid, outstanding and whether it is settled, as whoever added it sees it */
async function state(loanId: number) {
  const { createdBy, householdId } = await Loan.findOrFail(loanId)
  const { repaid, outstanding, settled } = (await findLoan({ id: createdBy, householdId }, loanId))!
  return [repaid, outstanding, settled]
}

async function assertRefused(
  assert: Assert,
  field: LoanField,
  message: RegExp,
  write: () => Promise<unknown>
) {
  try {
    await write()
  } catch (error) {
    if (!(error instanceof LoanException)) throw error
    assert.equal(error.field, field)
    assert.match(error.message, message)
    return
  }
  assert.fail(`Expected "${field}" to be refused`)
}

/** A PDF that can be attached, in a folder removed after the test */
async function upload(cleanup: (work: () => Promise<void>) => void) {
  const folder = await mkdtemp(join(tmpdir(), 'meowth-test-source-'))
  cleanup(() => rm(folder, { recursive: true, force: true }))
  const tmpPath = join(folder, 'a.pdf')
  await writeFile(tmpPath, '%PDF-1.4')

  return { add: [{ tmpPath, name: 'slip.pdf', size: 8 }], removeIds: [] }
}

const stored = () => readdir(attachmentsPath()).catch(() => [] as string[])

test.group('Loans', (group) => {
  let home: Home

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(inOurHousehold)
  group.each.setup(async () => {
    home = await household()
  })

  test('money lent leaves, and comes back in parts until settled', async ({ assert }) => {
    const { person, bank, cash } = home
    const { loan, opening } = await createLoan(loanInput(home), memberFor(person))

    assert.deepInclude(opening!.serialize(), {
      type: 'loan',
      loanPart: 'opening',
      amount: 30_000,
      date: '2026-01-10',
      fromAccountId: bank.id,
    })
    await opening!.refresh()
    assert.isNull(opening!.toAccountId)
    assert.isNull(opening!.categoryId)
    assert.deepEqual(await balances(home), [70_000, 50_000])
    assert.deepEqual(await state(loan.id), [0, 30_000, false])
    assert.deepEqual(await loanTotals(ours), { owedToUs: 30_000, owedByUs: 0 })

    const first = await addRepayment(loan.id, repay(cash, 10_000), memberFor(person))
    assert.equal(first.toAccountId, cash.id)
    assert.isNull(first.fromAccountId)
    assert.deepEqual(await balances(home), [70_000, 60_000])
    assert.deepEqual(await state(loan.id), [10_000, 20_000, false])

    await assertRefused(assert, 'amount', /Only ৳200(\.00)? is still owed/, () =>
      addRepayment(loan.id, repay(bank, 20_001), memberFor(person))
    )
    await addRepayment(loan.id, repay(bank, 20_000, { date: '2026-02-02' }), memberFor(person))
    assert.deepEqual(await balances(home), [90_000, 60_000])
    assert.deepEqual(await state(loan.id), [30_000, 0, true])
    assert.deepEqual(await loanTotals(ours), { owedToUs: 0, owedByUs: 0 })
    await assertRefused(assert, 'amount', /repaid in full/, () =>
      addRepayment(loan.id, repay(bank, 1), memberFor(person))
    )
  })

  test('money borrowed arrives, and leaves as it is paid back', async ({ assert }) => {
    const { person, cash } = home
    const { loan, opening } = await createLoan(
      loanInput(home, { direction: 'borrowed', amount: 40_000 }),
      memberFor(person)
    )
    assert.equal(opening!.toAccountId, home.bank.id)
    assert.isNull(opening!.fromAccountId)
    assert.deepEqual(await balances(home), [140_000, 50_000])

    const entry = await addRepayment(loan.id, repay(cash, 15_000), memberFor(person))
    assert.equal(entry.fromAccountId, cash.id)
    assert.isNull(entry.toAccountId)
    assert.deepEqual(await balances(home), [140_000, 35_000])
    assert.deepEqual(await state(loan.id), [15_000, 25_000, false])
    assert.deepEqual(await loanTotals(ours), { owedToUs: 0, owedByUs: 25_000 })
  })

  test('editing or deleting a repayment changes what is owed', async ({ assert }) => {
    const { person, bank, cash } = home
    const { loan } = await createLoan(loanInput(home), memberFor(person))
    const first = await addRepayment(loan.id, repay(cash, 10_000), memberFor(person))
    const second = await addRepayment(loan.id, repay(cash, 5_000), memberFor(person))

    // 30,000 less the other 5,000 leaves room for 25,000
    await assertRefused(assert, 'amount', /Only ৳250(\.00)? is still owed/, () =>
      updateRepayment(first.id, repay(cash, 25_001), memberFor(home.person))
    )
    await updateRepayment(first.id, repay(bank, 25_000, { note: ' all ' }), memberFor(home.person))
    assert.deepEqual(await state(loan.id), [30_000, 0, true])
    assert.deepEqual(await balances(home), [95_000, 55_000])
    const { note } = await Transaction.findOrFail(first.id)
    assert.equal(note, 'all')

    await deleteRepayment(second.id, memberFor(home.person))
    assert.deepEqual(await state(loan.id), [25_000, 5_000, false])
    assert.deepEqual(await balances(home), [95_000, 50_000])
    await assertRefused(assert, 'repayment', /no longer exists/, () =>
      deleteRepayment(second.id, memberFor(home.person))
    )
    await assertRefused(assert, 'repayment', /no longer exists/, () =>
      updateRepayment(second.id, repay(cash, 1), memberFor(home.person))
    )
  })

  test('a loan that predates the app moves money only when repaid', async ({ assert }) => {
    const { person, cash } = home
    const { loan, opening } = await createLoan(
      loanInput(home, { predatesApp: true, accountId: null, date: '2024-06-01' }),
      memberFor(person)
    )
    assert.isNull(opening)
    assert.deepEqual(await balances(home), [100_000, 50_000])
    assert.deepEqual(await state(loan.id), [0, 30_000, false])
    assert.deepEqual(await loanTotals(memberFor(person)), { owedToUs: 30_000, owedByUs: 0 })

    await addRepayment(loan.id, repay(cash, 30_000), memberFor(person))
    assert.deepEqual(await balances(home), [100_000, 80_000])
    assert.deepEqual(await state(loan.id), [30_000, 0, true])

    // Still no opening entry after a change, whatever account is sent
    const changed = await updateLoan(
      loan.id,
      loanInput(home, { date: '2024-06-02' }),
      memberFor(home.person)
    )
    assert.isNull(changed.opening)
    assert.isTrue(changed.loan.predatesApp)
    assert.lengthOf(await Transaction.all(), 1)
    assert.deepEqual(await balances(home), [100_000, 80_000])
  })

  test('changing a loan changes its opening entry', async ({ assert }) => {
    const { person, cash } = home
    const { loan, opening } = await createLoan(loanInput(home), memberFor(person))

    await updateLoan(
      loan.id,
      loanInput(home, {
        person: ' Karim ',
        direction: 'borrowed',
        amount: 20_000,
        date: '2026-01-05',
        dueOn: '2026-03-01',
        note: 'Roof',
        accountId: cash.id,
      }),
      memberFor(home.person)
    )

    const saved = await Loan.findOrFail(loan.id)
    assert.deepEqual(
      [saved.person, saved.direction, saved.amount, saved.date, saved.dueOn, saved.note],
      ['Karim', 'borrowed', 20_000, '2026-01-05', '2026-03-01', 'Roof']
    )
    const entry = await Transaction.findOrFail(opening!.id)
    assert.deepEqual(
      [entry.fromAccountId, entry.toAccountId, entry.amount, entry.date, entry.note],
      [null, cash.id, 20_000, '2026-01-05', 'Roof']
    )
    assert.deepEqual(await balances(home), [100_000, 70_000])
  })

  test('changing only its details needs no right on the account', async ({ assert }) => {
    const { person, bank, cash } = home
    const { loan, opening } = await createLoan(loanInput(home), memberFor(person))
    const manager = await createPerson()
    const people = [{ userId: manager.id, shared: true, manage: true }]
    await setSharing(loan.id, { everyone: false, people }, memberFor(person))
    await giveAccess(bank, person, {})
    // The entry keeps an account that nobody could choose now
    await bank.merge({ archivedAt: DateTime.now() }).save()
    const change = (by: User, fields: Partial<NewLoanInput>) =>
      updateLoan(loan.id, loanInput(home, fields), memberFor(by))
    const details = { person: 'Karim', dueOn: '2026-03-01' }

    for (const [by, note] of [
      [manager, 'Roof'],
      [person, 'Floor'],
    ] as const) {
      await change(by, { ...details, note })

      const saved = await Loan.findOrFail(loan.id)
      assert.deepEqual([saved.person, saved.dueOn, saved.note], ['Karim', '2026-03-01', note])
      const entry = await Transaction.findOrFail(opening!.id)
      assert.deepEqual(
        [entry.fromAccountId, entry.fromOwnerId, entry.toAccountId, entry.amount, entry.note],
        [bank.id, bank.userId, null, 30_000, note]
      )
    }

    const cannot = /^You cannot change or delete this entry, because you cannot add expenses/
    for (const fields of [
      { amount: 1 },
      { date: '2026-01-09' },
      { direction: 'borrowed' as const },
      { accountId: cash.id },
    ]) {
      await assertRefused(assert, 'loan', cannot, () => change(manager, fields))
    }
    // Not taken for "as it was"
    await assertRefused(assert, 'accountId', /Choose an account/, () =>
      change(manager, { accountId: null })
    )
    const entry = await Transaction.findOrFail(opening!.id)
    assert.deepEqual([entry.amount, entry.date, entry.note], [30_000, '2026-01-10', 'Floor'])
  })

  test('repayments limit what a loan can be changed to', async ({ assert }) => {
    const { person, cash } = home
    const { loan } = await createLoan(loanInput(home), memberFor(person))
    await addRepayment(loan.id, repay(cash, 10_000, { date: '2026-02-05' }), memberFor(person))
    await addRepayment(loan.id, repay(cash, 2_000, { date: '2026-02-01' }), memberFor(person))
    const change = (fields: Partial<NewLoanInput>) =>
      updateLoan(loan.id, loanInput(home, fields), memberFor(home.person))

    await assertRefused(assert, 'amount', /৳120(\.00)? has been repaid/, () =>
      change({ amount: 11_999 })
    )
    await assertRefused(assert, 'date', /repayment on 1 February 2026/, () =>
      change({ date: '2026-02-02' })
    )
    await assertRefused(assert, 'direction', /repayments/, () => change({ direction: 'borrowed' }))
    await change({ amount: 12_000, date: '2026-02-01' })
    assert.deepEqual(await state(loan.id), [12_000, 0, true])
    assert.deepEqual(await balances(home), [88_000, 62_000])
  })

  test('refuses bad loans', async ({ assert }) => {
    const archived = await createAccount({ archivedAt: DateTime.now() })
    await giveAccess(archived, home.person, { spend: true })
    const cases: [LoanField, RegExp, Partial<NewLoanInput>][] = [
      ['person', /Enter the name/, { person: ' ' }],
      ['person', /100 characters/, { person: 'x'.repeat(101) }],
      ['direction', /lent or borrowed/, { direction: 'given' as any }],
      ['amount', /greater than zero/, { amount: 0 }],
      ['amount', /greater than zero/, { amount: 1.5 }],
      ['amount', /too large/, { amount: 1_000_000_000_001 }],
      ['date', /valid date/, { date: '2026-02-30' }],
      ['date', /future/, { date: addDays(today(), 1) }],
      ['dueOn', /valid date/, { dueOn: 'soon' }],
      ['dueOn', /before the date/, { dueOn: '2026-01-09' }],
      ['dueOn', /too far away/, { dueOn: '2062-01-01' }],
      ['accountId', /Choose an account/, { accountId: null }],
      ['accountId', /does not exist/, { accountId: 2_147_483_647 }],
      ['accountId', /is archived/, { accountId: archived.id }],
    ]
    for (const [field, message, fields] of cases) {
      await assertRefused(assert, field, message, () =>
        createLoan(loanInput(home, fields), memberFor(home.person))
      )
    }
    // Nothing is left behind, also inside a caller's transaction
    assert.lengthOf(await Loan.all(), 0)
  })

  test('refuses bad repayments', async ({ assert }) => {
    const { person, cash } = home
    const { loan } = await createLoan(loanInput(home), memberFor(person))
    const archived = await createAccount({ archivedAt: DateTime.now() })
    await giveAccess(archived, person, { spend: true })
    const cases: [LoanField, RegExp, Partial<RepaymentInput>][] = [
      ['amount', /greater than zero/, { amount: 0 }],
      ['date', /from 10 January 2026, so it cannot be repaid earlier/, { date: '2026-01-09' }],
      ['date', /future/, { date: addDays(today(), 1) }],
      ['accountId', /does not exist/, { accountId: 2_147_483_647 }],
      ['accountId', /is archived/, { accountId: archived.id }],
    ]
    for (const [field, message, fields] of cases) {
      await assertRefused(assert, field, message, () =>
        addRepayment(loan.id, repay(cash, 100, fields), memberFor(person))
      )
    }
    await assertRefused(assert, 'loan', /no longer exists/, () =>
      addRepayment(0, repay(cash, 100), memberFor(person))
    )
    // On the day of the loan is fine
    await addRepayment(loan.id, repay(cash, 100, { date: '2026-01-10' }), memberFor(person))
  })

  test('entries keep an account that was archived since', async ({ assert }) => {
    const { person, bank, cash } = home
    const { loan } = await createLoan(loanInput(home), memberFor(person))
    const entry = await addRepayment(loan.id, repay(cash, 100), memberFor(person))
    await bank.merge({ archivedAt: DateTime.now() }).save()
    await cash.merge({ archivedAt: DateTime.now() }).save()

    await updateLoan(loan.id, loanInput(home, { person: 'Karim' }), memberFor(home.person))
    await updateRepayment(entry.id, repay(cash, 200), memberFor(home.person))
    await assertRefused(assert, 'accountId', /is archived/, () =>
      updateRepayment(entry.id, repay(bank, 200), memberFor(home.person))
    )
  })

  test('an account with loan entries cannot be deleted', async ({ assert }) => {
    await createLoan(loanInput(home), memberFor(home.person))

    await assert.rejects(
      () => deleteAccount(home.bank.id, { ...memberFor(home.person), id: home.bank.userId }),
      /only be archived/
    )
  })

  test('a loan is deleted only without repayments', async ({ assert }) => {
    const { person, cash } = home
    const { loan, opening } = await createLoan(loanInput(home), memberFor(person))
    const entry = await addRepayment(loan.id, repay(cash, 100), memberFor(person))
    await Attachment.create({
      transactionId: opening!.id,
      originalName: 'slip.pdf',
      mimeType: 'application/pdf',
      size: 8,
      storagePath: 'opening-slip',
      uploadedBy: person.id,
    })

    await assertRefused(assert, 'loan', /Delete the repayments first/, () =>
      deleteLoan(loan.id, memberFor(home.person))
    )
    await deleteRepayment(entry.id, memberFor(home.person))
    const deleted = await deleteLoan(loan.id, memberFor(home.person))

    assert.deepEqual(deleted.storagePaths, ['opening-slip'])
    assert.equal(deleted.opening!.id, opening!.id)
    assert.lengthOf(await Loan.all(), 0)
    assert.lengthOf(await Transaction.all(), 0)
    assert.lengthOf(await Attachment.all(), 0)
    assert.deepEqual(await balances(home), [100_000, 50_000])
    await assertRefused(assert, 'loan', /no longer exists/, () =>
      deleteLoan(loan.id, memberFor(home.person))
    )
  })

  test('the ledger leaves loan entries alone', async ({ assert }) => {
    const { opening } = await createLoan(loanInput(home), memberFor(home.person))

    await assert.rejects(
      () => deleteEntry(opening!.id, memberFor(home.person)),
      /belongs to a loan/
    )
    // Nor is the opening entry a repayment
    await assertRefused(assert, 'repayment', /no longer exists/, () =>
      deleteRepayment(opening!.id, memberFor(home.person))
    )
  })

  test('lists open loans by due date, then the settled ones', async ({ assert }) => {
    const { person, cash } = home
    const add = async (name: string, fields: Partial<NewLoanInput>) => {
      const input = loanInput(home, { person: name, amount: 500, ...fields })
      const { loan } = await createLoan(input, memberFor(person))
      return loan
    }
    const settled = await add('Settled', { dueOn: '2026-01-11' })
    await addRepayment(settled.id, repay(cash, 500), memberFor(person))
    await add('Undated', {})
    await add('Later', { dueOn: '2026-05-01' })
    await add('Sooner', { dueOn: '2026-04-01', direction: 'borrowed' })

    const list = await listLoans(ours)
    assert.deepEqual(
      list.map(({ loan, outstanding }) => [loan.person, outstanding]),
      [
        ['Sooner', 500],
        ['Later', 500],
        ['Undated', 500],
        ['Settled', 0],
      ]
    )
    assert.deepEqual(await loanTotals(ours), { owedToUs: 1_000, owedByUs: 500 })
  })

  test('finds a loan with its entries, newest first', async ({ assert }) => {
    const { person, cash } = home
    const { loan, opening } = await createLoan(loanInput(home), memberFor(person))
    const entry = await addRepayment(loan.id, repay(cash, 100), memberFor(person))

    const found = (await findLoan(await firstMember(), loan.id))!
    assert.deepEqual(
      found.entries.map((one) => one.id),
      [entry.id, opening!.id]
    )
    assert.equal(found.entries[0].toAccount.id, cash.id)
    assert.equal(found.entries[0].creator.id, person.id)
    assert.isNull(found.entries[0].category)
    assert.lengthOf(found.entries[0].attachments, 0)
    assert.isNull(await findLoan(await firstMember(), 0))
    assert.isNull(await findLoan(await firstMember(), 2_147_483_648))
  })

  test('change no report or budget figure', async ({ assert }) => {
    const { person, bank, cash } = home
    const month = currentMonth()
    const food = await createCategory({ name: 'Food' })
    const salary = await createCategory({ name: 'Salary', kind: 'income' })
    await setDefaultLimit(ours, food.id, 5_000)
    await setSavingsTarget(person, 10_000)
    const details = { date: today(), note: null }
    await createEntry(
      { ...details, type: 'expense', amount: 700, fromAccountId: cash.id, categoryId: food.id },
      memberFor(person)
    )
    await createEntry(
      { ...details, type: 'income', amount: 9_000, toAccountId: bank.id, categoryId: salary.id },
      memberFor(person)
    )
    const figures = async () => ({
      totals: await monthTotals(ours, month),
      series: await monthSeries(ours, month, 6),
      expense: await categoryTotals(ours, month, 'expense'),
      income: await categoryTotals(ours, month, 'income'),
      spendingChange: await compareMonths(ours, month, 'expense'),
      earningChange: await compareMonths(ours, month, 'income'),
      budget: await budgetOverview(memberFor(person), month),
    })
    const before = await figures()
    assert.deepInclude(before.totals, { income: 9_000, expense: 700 })
    const checks = await LimitCheck.all()

    for (const direction of ['lent', 'borrowed'] as const) {
      const input = loanInput(home, { direction, date: today() })
      const { loan } = await createLoan(input, memberFor(person))
      assert.deepEqual(await figures(), before)

      const entry = await addRepayment(
        loan.id,
        repay(cash, 8_000, { date: today() }),
        memberFor(person)
      )
      await updateRepayment(entry.id, repay(bank, 9_000, { date: today() }), memberFor(home.person))
      await updateLoan(loan.id, { ...input, amount: 40_000 }, memberFor(home.person))
      assert.deepEqual(await figures(), before)
    }
    const after = await LimitCheck.all()
    assert.lengthOf(after, checks.length)
  })

  test('takes files on the opening entry and on repayments', async ({ assert, cleanup }) => {
    const { person, cash } = home
    cleanup(() => rm(attachmentsPath(), { recursive: true, force: true }))
    const changes = await upload(cleanup)
    let loanId = 0

    const opening = await saveWithAttachments(
      async (client) => {
        const saved = await createLoan(loanInput(home), memberFor(person), { client })
        loanId = saved.loan.id
        return saved.opening!
      },
      changes,
      memberFor(person)
    )
    const repayment = await saveWithAttachments(
      (client) => addRepayment(loanId, repay(cash, 100), memberFor(person), { client }),
      changes,
      memberFor(person)
    )
    assert.lengthOf(await stored(), 2)

    // A change that is refused stores nothing
    await assertRefused(assert, 'amount', /still owed/, () =>
      saveWithAttachments(
        (client) =>
          updateRepayment(repayment.id, repay(cash, 30_001), memberFor(home.person), { client }),
        changes,
        memberFor(person)
      )
    )
    assert.lengthOf(await stored(), 2)

    const [file] = await Attachment.query().where('transactionId', opening.id)
    await saveWithAttachments(
      async (client) => {
        const saved = await updateLoan(loanId, loanInput(home), memberFor(home.person), { client })
        return saved.opening!
      },
      { add: [], removeIds: [file.id] },
      memberFor(person)
    )
    assert.lengthOf(await stored(), 1)

    const deleted = await deleteRepayment(repayment.id, memberFor(home.person))
    assert.lengthOf(deleted.attachments, 1)
    await removeFiles(deleted.attachments.map((one) => one.storagePath))
    assert.lengthOf(await stored(), 0)
    assert.lengthOf(await Attachment.all(), 0)
  })
})

/** Committed for real, as these need several connections */
test.group('Loans, changes at the same time', (group) => {
  let home: Home

  group.each.setup(async () => {
    home = await household()
    return async () => {
      const { person, bank, cash } = home
      await db.from('transactions').where('created_by', person.id).delete()
      await db.from('loans').where('created_by', person.id).delete()
      await db.from('accounts').whereIn('id', [bank.id, cash.id]).delete()
      await removePeople(person.id)
      queue.fake().clear()
    }
  })

  const lend = (fields: Partial<NewLoanInput> = {}) =>
    createLoan(loanInput(home, fields), memberFor(home.person))

  /** True once the work waits for a lock, false if it finishes without waiting */
  async function waitsForLock(work: Promise<unknown>) {
    let finished = false
    const finish = () => (finished = true)
    work.then(finish, finish)

    while (!finished) {
      const { rows } = await db.rawQuery(
        `select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`
      )
      if (rows.length > 0) return true
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return false
  }

  /** Starts "second" while "first" holds its locks, then lets "first" commit */
  async function after<T>(
    first: (options: { client: Awaited<ReturnType<typeof db.transaction>> }) => Promise<unknown>,
    second: () => Promise<T>
  ) {
    const client = await db.transaction()
    await first({ client })
    const work = second()
    // Not yet awaited, so that a refusal is not reported as unhandled
    work.catch(() => {})
    await waitForLocks(1)
    await client.commit()

    return work
  }

  test('repayments at once never repay more than is owed', async ({ assert }) => {
    const { loan } = await lend()

    const blocker = await db.transaction()
    await blocker.from('loans').where('id', loan.id).forUpdate()
    const all = [1, 2, 3].map(() =>
      addRepayment(loan.id, repay(home.cash, 20_000), memberFor(home.person))
    )
    const settled = Promise.allSettled(all)
    await waitForLocks(3)
    await blocker.commit()
    const results = await settled

    assert.lengthOf(
      results.filter((one) => one.status === 'fulfilled'),
      1
    )
    for (const one of results) {
      if (one.status === 'rejected') assert.match(one.reason.message, /Only ৳100(\.00)? is still/)
    }
    assert.deepEqual(await state(loan.id), [20_000, 10_000, false])
  })

  test('an edit waits for another repayment and sees it', async ({ assert }) => {
    const { loan } = await lend()
    const entry = await addRepayment(loan.id, repay(home.cash, 100), memberFor(home.person))

    await assert.rejects(
      () =>
        after(
          (options) =>
            addRepayment(loan.id, repay(home.cash, 20_000), memberFor(home.person), options),
          () => updateRepayment(entry.id, repay(home.cash, 10_001), memberFor(home.person))
        ),
      /Only ৳100(\.00)? is still/
    )
  })

  test('lowering the amount waits for a repayment and sees it', async ({ assert }) => {
    const { loan } = await lend()

    await assert.rejects(
      () =>
        after(
          (options) =>
            addRepayment(loan.id, repay(home.cash, 20_000), memberFor(home.person), options),
          () => updateLoan(loan.id, loanInput(home, { amount: 19_999 }), memberFor(home.person))
        ),
      /has been repaid/
    )
  })

  test('a repayment waits for a lowered amount and sees it', async ({ assert }) => {
    const { loan } = await lend()

    await assert.rejects(
      () =>
        after(
          (options) =>
            updateLoan(
              loan.id,
              loanInput(home, { amount: 19_999 }),
              memberFor(home.person),
              options
            ),
          () => addRepayment(loan.id, repay(home.cash, 20_000), memberFor(home.person))
        ),
      /still owed/
    )
  })

  test('a repayment of a loan being deleted is refused plainly', async ({ assert }) => {
    for (const predatesApp of [false, true]) {
      const { loan } = await lend({ predatesApp })

      await assertRefused(assert, 'loan', /no longer exists/, () =>
        after(
          (options) => deleteLoan(loan.id, memberFor(home.person), options),
          () => addRepayment(loan.id, repay(home.cash, 100), memberFor(home.person))
        )
      )
    }
  })

  test('deleting a loan waits for a repayment and then refuses', async ({ assert }) => {
    for (const predatesApp of [false, true]) {
      const { loan } = await lend({ predatesApp })

      await assertRefused(assert, 'loan', /repayments first/, () =>
        after(
          (options) =>
            addRepayment(loan.id, repay(home.cash, 100), memberFor(home.person), options),
          () => deleteLoan(loan.id, memberFor(home.person))
        )
      )
    }
  })

  test('changing a loan waits for its deletion and then refuses', async ({ assert }) => {
    const { loan } = await lend()

    await assertRefused(assert, 'loan', /no longer exists/, () =>
      after(
        (options) => deleteLoan(loan.id, memberFor(home.person), options),
        () => updateLoan(loan.id, loanInput(home), memberFor(home.person))
      )
    )
    assert.lengthOf(await Transaction.query().where('createdBy', home.person.id), 0)
  })

  test('a repayment deleted while it is edited is gone', async ({ assert }) => {
    const { loan } = await lend()
    const entry = await addRepayment(loan.id, repay(home.cash, 100), memberFor(home.person))

    await assertRefused(assert, 'repayment', /no longer exists/, () =>
      after(
        (options) => deleteRepayment(entry.id, memberFor(home.person), options),
        () => updateRepayment(entry.id, repay(home.cash, 200), memberFor(home.person))
      )
    )
  })

  /** What the cash account holds once each write is committed, from 20,900 */
  type Write = {
    title: string
    expected: number
    run: (loanId: number, entryId: number, options: { client?: any }) => Promise<unknown>
  }
  const writes: Write[] = [
    {
      title: 'a new loan',
      expected: 16_900,
      run: (_, __, options) =>
        createLoan(
          loanInput(home, { accountId: home.cash.id, amount: 4_000 }),
          memberFor(home.person),
          options
        ),
    },
    {
      title: 'a new repayment',
      expected: 22_900,
      run: (loanId, _, options) =>
        addRepayment(loanId, repay(home.cash, 2_000), memberFor(home.person), options),
    },
    {
      title: 'a changed repayment',
      expected: 20_100,
      run: (_, entryId, options) =>
        updateRepayment(entryId, repay(home.cash, 100), memberFor(home.person), options),
    },
    {
      title: 'a deleted repayment',
      expected: 20_000,
      run: (_, entryId, options) => deleteRepayment(entryId, memberFor(home.person), options),
    },
    {
      title: 'a changed opening entry',
      expected: 50_900,
      run: (loanId, _, options) =>
        updateLoan(loanId, loanInput(home), memberFor(home.person), options),
    },
  ]

  test('a cash count waits for {title}')
    .with(writes)
    .run(async ({ assert }, { run, expected }) => {
      // Cash: 50,000 less 30,000 lent from it, plus 900 repaid into it
      const { loan } = await lend({ accountId: home.cash.id })
      const entry = await addRepayment(loan.id, repay(home.cash, 900), memberFor(home.person))
      assert.deepEqual(await balances(home), [100_000, 20_900])

      const client = await db.transaction()
      await run(loan.id, entry.id, { client })
      const count = countCash(
        { accountId: home.cash.id, countedAmount: 1_000 },
        memberFor(home.person)
      )
      const waited = await waitsForLock(count)
      await client.commit()

      const counted = await count
      assert.isTrue(waited)
      assert.equal(counted.expected, expected)
      assert.equal((await findBalance(home.cash.id))!.balance, 1_000)
    })
})
