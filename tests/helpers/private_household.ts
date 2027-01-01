import type User from '#models/user'
import Attachment from '#models/attachment'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setDefaultLimit } from '#services/planning/budget_service'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { today } from '#utils/dates'
import { createEntry } from '#services/ledger/ledger_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { formatTaka } from '#shared/money'
import { createScheduledItem } from '#services/planning/scheduled_item_service'
import { switchHousehold } from '#services/households/household_service'
import { isObject, numbersInText } from '#tests/helpers/isolation'
import { createOtherHousehold, createPerson, enter, memberFor } from '#tests/helpers/households'
import { cardFields, createAccount, createCategory } from '#tests/helpers/ledger'

/**
 * A household in which one person keeps everything private, for
 * "tests/functional/privacy.spec.ts".
 */

/** In every private text, and in nothing that others may read */
export const MARK = 'Quokka'

/**
 * Every private amount, in paisa. Whatever others may see is far below these, so a
 * larger number is a leak, also a total or a balance that has one of them in it.
 */
export const SECRETS = {
  openingBalance: 41_000_003,
  cashBalance: 33_000_097,
  archivedBalance: 19_000_083,
  cardDebt: 27_000_061,
  creditLimit: 98_000_071,
  income: 52_000_017,
  transfer: 63_000_029,
  loan: 74_000_031,
  repayment: 15_000_041,
  /** Spent in another household from the same account */
  elsewhere: 44_000_101,
}
/** Lent before the app, which only the person who added it may ever see */
export const OLD_LOAN = 86_000_053

const LARGE = 10_000_000

export type PrivateHome = Awaited<ReturnType<typeof privateHome>>

/** "owner" has all of it. "guest" is another member of both households, with nothing. */
export async function privateHome(guest: User) {
  const owner = await createPerson({ fullName: 'Owner' })
  const by = memberFor(owner)
  const date = today()
  const note = `${MARK} note`

  const mine = { userId: owner.id }
  const { openingBalance, cardDebt, creditLimit } = SECRETS
  const bank = await createAccount({ ...mine, name: 'Bank', openingBalance })
  const wallet = await createAccount({ ...mine, name: 'Wallet', type: 'wallet' })
  const cash = await createAccount({
    ...mine,
    name: 'Cash',
    type: 'cash',
    openingBalance: SECRETS.cashBalance,
  })
  const old = await createAccount({
    ...mine,
    name: 'Old',
    openingBalance: SECRETS.archivedBalance,
    archivedAt: DateTime.now(),
  })
  const card = await createAccount({
    ...cardFields,
    ...mine,
    name: 'Card',
    openingBalance: -cardDebt,
    creditLimit,
    // Due today, whatever day that is
    dueDay: Number(date.slice(-2)),
    createdAt: DateTime.now().minus({ months: 2 }),
  })
  const own = await createAccount({ name: 'Own', userId: guest.id, openingBalance: 90_000 })

  const food = await createCategory({ name: 'Food' })
  const salary = await createCategory({ name: 'Salary', kind: 'income' })
  await setDefaultLimit(by, food.id, 1_000)
  const spend = (from: { id: number }, amount: number) =>
    createEntry(
      { type: 'expense', amount, date, note: 'Rice', fromAccountId: from.id, categoryId: food.id },
      by
    )
  const expense = await spend(bank, 1_100)
  await spend(card, 2_300)
  const income = await createEntry(
    {
      type: 'income',
      amount: SECRETS.income,
      date,
      note,
      toAccountId: bank.id,
      categoryId: salary.id,
    },
    by
  )
  const transfer = await createEntry(
    {
      type: 'transfer',
      amount: SECRETS.transfer,
      date,
      note,
      fromAccountId: bank.id,
      toAccountId: wallet.id,
    },
    by
  )

  const lending = { person: `${MARK} friend`, direction: 'lent' as const, date, dueOn: date, note }
  const { loan, opening } = await createLoan(
    { ...lending, amount: SECRETS.loan, accountId: bank.id, predatesApp: false },
    by
  )
  const repayment = await addRepayment(
    loan.id,
    { amount: SECRETS.repayment, date, accountId: bank.id, note },
    by
  )
  const { loan: oldLoan } = await createLoan(
    { ...lending, amount: OLD_LOAN, accountId: null, predatesApp: true },
    by
  )
  const cost = await createScheduledItem(
    {
      name: 'Rent',
      amount: 1_700,
      categoryId: food.id,
      accountId: bank.id,
      frequency: 'monthly',
      nextDueOn: date,
      note: null,
    },
    by
  )

  // The same two people, with the same account, in another household
  const { household: other } = await createOtherHousehold('Office')
  for (const person of [owner, guest]) await enter(person, other)
  const inOther = memberFor(owner)
  const rent = await createCategory({ householdId: other.id })
  await createEntry(
    {
      type: 'expense',
      amount: SECRETS.elsewhere,
      date,
      note,
      fromAccountId: bank.id,
      categoryId: rent.id,
    },
    inOther
  )
  for (const person of [owner, guest]) {
    await switchHousehold(by.householdId, person)
    await person.refresh()
  }

  const file = async (entryId: number) => {
    const storagePath = `private-${entryId}`
    await mkdir(attachmentsPath(), { recursive: true })
    await writeFile(join(attachmentsPath(), storagePath), `%PDF-1.4 ${MARK} content`)
    const { id } = await Attachment.create({
      transactionId: entryId,
      originalName: `${MARK}.pdf`,
      mimeType: 'application/pdf',
      size: 24,
      storagePath,
      uploadedBy: owner.id,
    })
    return id
  }

  return {
    owner,
    accounts: { bank, wallet, cash, old, card },
    ...{ own, food, salary, expense, income, transfer, loan, oldLoan, repayment, cost },
    files: [await file(income.id), await file(opening!.id), await file(repayment.id)],
    /** The household that is not open */
    other,
  }
}

/** In every name from "hideNames", and in nothing that someone without a right may read */
export const NAME = 'Numbat'

/** Gives the accounts of the owner names that can be searched for */
export async function hideNames({ accounts }: PrivateHome) {
  for (const { id } of Object.values(accounts)) {
    await db
      .from('accounts')
      .where({ id })
      .update({ name: `${NAME} ${id}` })
  }
}

/** Everything private in what someone was sent: a page object, other data or plain text */
export function privateIn(value: unknown): string[] {
  if (typeof value === 'number') return Math.abs(value) >= LARGE ? [String(value)] : []
  if (typeof value === 'string') {
    return [
      ...(value.includes(MARK) ? [MARK] : []),
      ...numbersInText(value)
        .filter((number) => privateIn(number).length)
        .map(String),
    ]
  }
  if (!isObject(value)) return []

  return Object.entries(value).flatMap(([key, item]) =>
    // The public key of web push, which is random
    key === 'push' ? [] : [...privateIn(key), ...privateIn(item)]
  )
}

/** Both ways an amount is written: paisa in data, and taka in messages */
export const isIn = (text: string, paisa: number) =>
  text.includes(String(paisa)) || text.includes(formatTaka(paisa))

/** Runs something and takes back all that it stored. Needs a global transaction. */
export async function takingBack<T>(run: () => Promise<T>): Promise<T> {
  await db.rawQuery('savepoint attempt')
  try {
    return await run()
  } finally {
    await db.rawQuery('rollback to savepoint attempt')
    await db.rawQuery('release savepoint attempt')
  }
}
