import type User from '#models/user'
import type Household from '#models/household'
import LimitCheck from '#models/limit_check'
import Notification from '#models/notification'
import PushDelivery from '#models/push_delivery'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { archiveAccount, createAccount } from '#services/accounts/account_service'
import { setAccess } from '#services/access/account_sharing_service'
import { saveAlert } from '#services/alerts/alert_delivery_service'
import { saveWithAttachments } from '#services/attachments/attachment_service'
import { setDefaultLimit, setMonthLimit, setSavingsTarget } from '#services/planning/budget_service'
import { archiveCategory, createCategory } from '#services/planning/category_service'
import { currentMonth, today } from '#utils/dates'
import { createEntry, type EntryInput } from '#services/ledger/ledger_service'
import { saveRepaidAlert } from '#services/loans/loan_alert_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import { addRepayment, createLoan } from '#services/loans/loan_service'
import { deleteLogin } from '#services/workflows/login_deletion_service'
import { issueToken } from '#services/auth/email_token_service'
import { laterWorkSettled } from '#services/system/after_answer_service'
import { createHousehold } from '#services/households/household_service'
import { answerInvitation, invite } from '#services/households/invitation_service'
import { pushesSettled } from '#services/alerts/push_delivery_service'
import { createPerson, leave } from '#tests/helpers/households'
import { createScheduledItem, markPaid } from '#services/planning/scheduled_item_service'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type Transaction from '#models/transaction'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** In every text of a marked household, and in nothing else */
export const MARK = 'Xanadu'

/** The rows of a household that a request can name */
export type Ids = Awaited<ReturnType<typeof fillHousehold>>

type Options = {
  household: Household
  /** Has the accounts, the savings target and the alerts */
  owner: User
  /** Has entered everything else. A member, as the owner is. */
  recorder: User
  /** Gives it texts and amounts that cannot be anywhere by chance */
  marked: boolean
}

/**
 * Gives a household one of everything the app stores, through the services. A new
 * table needs its rows here.
 */
export async function fillHousehold({ household, owner, recorder, marked }: Options) {
  const member = { id: recorder.id, householdId: household.id }
  const date = today()
  const month = currentMonth()
  const text = (words: string) => `${marked ? MARK : 'My'} ${words}`
  // More than ten million taka each, or a few hundred at most
  const money = (size: number) => (marked ? size * 1_000_000_000 + 37 : size * 100)

  const account = (type: 'bank' | 'wallet' | 'cash', name: string, size: number) =>
    createAccount(type, { name: text(name), openingBalance: size && money(size) }, owner)
  const bank = await account('bank', 'bank', 60)
  const wallet = await account('wallet', 'wallet', 11)
  const cash = await account('cash', 'purse', 13)
  const spareAccount = await account('bank', 'unused account', 0)
  const oldAccount = await account('bank', 'closed account', 0)
  await archiveAccount(oldAccount.id, { id: owner.id, householdId: household.id })
  const card = await createAccount(
    'card',
    {
      name: text('card'),
      amountOwed: money(17),
      creditLimit: money(90),
      statementDay: 1,
      dueDay: 28,
    },
    owner
  )

  // Someone else in it, who may do some things with the accounts of the owner. The
  // recorder may use those that the entries below are on.
  const relative = await createPerson({ household, fullName: text('relative') })
  const asOwner = { id: owner.id, householdId: household.id }
  await setAccess(bank.id, relative.id, { view: true, spend: false, manage: true }, asOwner)
  if (recorder.id !== owner.id) {
    for (const { id } of [bank, card]) {
      await setAccess(id, recorder.id, { view: true, spend: true, manage: true }, asOwner)
    }
  }

  const category = (name: string, parentId: number | null = null) =>
    createCategory(member, { name: text(name), kind: 'expense', parentId })
  const food = await category('food')
  const groceries = await category('groceries', food.id)
  const spareCategory = await category('unused category')
  const oldCategory = await category('closed category')
  await archiveCategory(member, oldCategory.id)
  const salary = await createCategory(member, { name: text('salary'), kind: 'income' })

  await setDefaultLimit(member, food.id, money(2))
  await setMonthLimit(member, groceries.id, month, money(4))
  await setSavingsTarget(owner, money(6))
  // A link in a mail that they have not used
  await issueToken(owner, 'verify_email', 24)

  // The first is from this household, the second is for its owner to answer
  const inviteFrom = (from: Household, email: string) =>
    invite(email, { id: from.ownerId, householdId: from.id }, '203.0.113.99', Promise.resolve())
  const invitation = await inviteFrom(
    household,
    `${text('guest').replace(' ', '.').toLowerCase()}@example.com`
  )
  const host = await createHousehold(
    { name: text('other family') },
    await createPerson({ household: null, fullName: text('host') })
  )
  // Tells the owner, as their address is confirmed
  const received = await inviteFrom(host, owner.email)
  // Someone who declines, which tells the owner too
  const other = await createPerson({
    household: null,
    fullName: text('someone else'),
    email: `${text('someone').replace(' ', '.').toLowerCase()}@example.com`,
  })
  const declined = await inviteFrom(household, other.email)
  await laterWorkSettled()
  await answerInvitation(declined.id, 'declined', other)
  await laterWorkSettled()
  await pushesSettled()
  const alertOf = (kind: Notification['kind'], { id: invitationId }: { id: number }) =>
    Notification.findByOrFail({ kind, invitationId })
  const invitedAlert = await alertOf('invited', received)
  const answerAlert = await alertOf('invite_declined', declined)

  const entry = (input: Partial<EntryInput>) => (client?: TransactionClientContract) =>
    createEntry({ date, note: text('note'), ...input } as EntryInput, member, { client })
  // For the relative, as the scheduled costs below are
  const personalForId = relative.id
  const expense = await withFile(
    entry({
      type: 'expense',
      amount: money(3),
      fromAccountId: bank.id,
      categoryId: food.id,
      personalForId,
    })
  )
  await entry({
    type: 'expense',
    amount: money(5),
    fromAccountId: card.id,
    categoryId: groceries.id,
  })()
  const income = await entry({
    type: 'income',
    amount: money(29),
    toAccountId: bank.id,
    categoryId: salary.id,
  })()
  const transfer = await entry({
    type: 'transfer',
    amount: money(8),
    fromAccountId: bank.id,
    toAccountId: wallet.id,
  })()

  const costInput = {
    categoryId: food.id,
    accountId: bank.id,
    frequency: 'monthly' as const,
    nextDueOn: date,
    note: text('note'),
    personalForId,
  }
  const cost = await createScheduledItem(
    { ...costInput, name: text('rent'), amount: money(7) },
    member
  )
  const paidCost = await createScheduledItem(
    { ...costInput, name: text('internet'), amount: money(1) },
    member
  )
  const { payment } = await markPaid(
    paidCost.id,
    { dueOn: date, amount: money(1), date, fromAccountId: bank.id },
    member
  )

  const loanInput = {
    person: text('friend'),
    direction: 'lent' as const,
    amount: money(19),
    date,
    dueOn: date,
    note: text('note'),
    accountId: bank.id,
    predatesApp: false,
  }
  const opening = await withFile(async (client) => {
    const saved = await createLoan(loanInput, member, { client })
    return saved.opening!
  })
  const repayment = await withFile((client) =>
    addRepayment(
      opening.entry.loanId!,
      { amount: money(9), date, accountId: bank.id, note: text('note') },
      member,
      { client }
    )
  )
  const { loan: unpaidLoan } = await createLoan({ ...loanInput, direction: 'borrowed' }, member)
  const { loan: oldLoan } = await createLoan(
    { ...loanInput, accountId: null, predatesApp: true },
    member
  )

  // The relative shares one with the owner, who is told of that, and of what is paid back
  const asRelative = { id: relative.id, householdId: household.id }
  await setAccess(cash.id, relative.id, { view: false, spend: true, manage: false }, asOwner)
  const { loan: sharedLoan } = await createLoan(
    {
      ...{ ...loanInput, person: text('cousin'), amount: money(14) },
      ...{ accountId: null, predatesApp: true },
    },
    asRelative
  )
  const { alert: sharedAlert } = await setSharing(
    sharedLoan.id,
    { everyone: false, people: [{ userId: owner.id, shared: true, manage: true }] },
    asRelative
  )
  const repaidAlert = await db.transaction(async (client) => {
    const input = { amount: money(3), date, accountId: cash.id, note: text('note') }
    const repaid = await addRepayment(sharedLoan.id, input, asRelative, { client })
    return saveRepaidAlert(repaid, asRelative, client)
  })

  // Someone who was a member, and left after all of this was recorded. They could use
  // some accounts of the owner, and the recorder theirs
  const former = await createPerson({ household, fullName: text('former member') })
  const asFormer = { id: former.id, householdId: household.id }
  const formerAccount = await createAccount(
    'cash',
    { name: text('left account'), openingBalance: money(23) },
    former
  )
  const everything = { view: true, spend: true, manage: true }
  await setAccess(formerAccount.id, recorder.id, everything, asFormer)
  for (const { id } of [bank, card]) await setAccess(id, former.id, everything, asOwner)
  const formerExpense = await entry({
    type: 'expense',
    amount: money(2),
    fromAccountId: formerAccount.id,
    categoryId: food.id,
    personalForId: former.id,
  })()
  // For them, from the account of someone who stays
  await entry({
    type: 'expense',
    amount: money(1),
    fromAccountId: card.id,
    categoryId: food.id,
    personalForId: former.id,
  })()
  await entry({
    type: 'transfer',
    amount: money(1),
    fromAccountId: card.id,
    toAccountId: formerAccount.id,
  })()
  const formerLoan = await createLoan({ ...loanInput, accountId: card.id }, asOwner)
  await addRepayment(
    formerLoan.loan.id,
    { amount: money(4), date, accountId: formerAccount.id, note: text('note') },
    asFormer
  )
  const formerCost = await createScheduledItem(
    {
      ...costInput,
      ...{ name: text('gym'), amount: money(1) },
      ...{ accountId: formerAccount.id, personalForId: former.id },
    },
    asFormer
  )
  await leave(asFormer)

  // And someone who has deleted their login. What others see of them stays
  const gone = await createPerson({ household, fullName: text('deleted') })
  const goneAccount = await createAccount(
    'cash',
    { name: text('deleted account'), openingBalance: money(21) },
    gone
  )
  const goneExpense = await createEntry(
    {
      ...{ type: 'expense', date, note: text('note'), amount: money(1), personalForId: null },
      ...{ fromAccountId: goneAccount.id, categoryId: food.id },
    } as EntryInput,
    { id: gone.id, householdId: household.id }
  )
  await deleteLogin(gone, 'password', '203.0.113.98')

  const check = await LimitCheck.findByOrFail('transactionId', expense.entry.id)
  await db
    .table('reminder_days')
    .insert({ household_id: household.id, day: date, created_at: new Date() })
  const alert = (columns: Parameters<typeof saveAlert>[0]) =>
    db.transaction((client) =>
      saveAlert(
        columns,
        { recipients: [owner.id], expiresAt: DateTime.now().plus({ hours: 6 }) },
        client
      )
    )
  const limitAlert = await alert({
    kind: 'limit',
    householdId: household.id,
    limitCheckId: check.id,
    transactionId: expense.entry.id,
    categoryId: food.id,
    categoryName: food.name,
    expenseCategoryName: food.name,
    amount: money(3),
    total: money(9),
    limitAmount: money(2),
    month,
    createdBy: recorder.id,
  })
  const costAlert = await alert({
    kind: 'cost_due',
    householdId: household.id,
    scheduledItemId: cost.id,
    name: cost.name,
    amount: money(7),
    dueOn: date,
    madeOn: date,
  })
  const cardAlert = await alert({
    kind: 'card_due',
    accountId: card.id,
    name: card.name,
    amount: money(17),
    dueOn: date,
    madeOn: date,
  })

  // Not due yet, or a request that sends alerts would send these along
  await PushDelivery.query().update({ nextAttemptAt: DateTime.now().plus({ hours: 1 }) })

  async function withFile(write: (client: TransactionClientContract) => Promise<Transaction>) {
    const folder = await mkdtemp(join(tmpdir(), 'meowth-isolation-'))
    try {
      const tmpPath = join(folder, 'file')
      const content = `%PDF-1.4 ${text('content')}`
      await writeFile(tmpPath, content)
      const file = { tmpPath, name: `${text('receipt')}.pdf`, size: content.length }
      const saved = await saveWithAttachments(write, { add: [file], removeIds: [] }, member)
      await saved.load('attachments')

      return { entry: saved, file: saved.attachments[0].id }
    } finally {
      await rm(folder, { recursive: true })
    }
  }

  return {
    household: household.id,
    person: owner.id,
    /** A member who was given access to "bank" */
    relative: relative.id,
    bank: bank.id,
    wallet: wallet.id,
    cash: cash.id,
    card: card.id,
    spareAccount: spareAccount.id,
    oldAccount: oldAccount.id,
    food: food.id,
    groceries: groceries.id,
    salary: salary.id,
    spareCategory: spareCategory.id,
    oldCategory: oldCategory.id,
    expense: expense.entry.id,
    expenseFile: expense.file,
    income: income.id,
    transfer: transfer.id,
    cost: cost.id,
    /** The expense that paid a scheduled cost */
    costPayment: payment.transactionId!,
    /** Lent, with an opening entry and a repayment */
    loan: opening.entry.loanId!,
    openingFile: opening.file,
    repayment: repayment.entry.id,
    repaymentFile: repayment.file,
    /** Borrowed, and nothing paid back */
    unpaidLoan: unpaidLoan.id,
    /** Someone who left, their account, and what is still there of them */
    former: former.id,
    formerAccount: formerAccount.id,
    formerExpense: formerExpense.id,
    formerLoan: formerLoan.loan.id,
    formerCost: formerCost.id,
    /** Someone whose login is deleted, with an expense that they paid */
    gone: gone.id,
    goneAccount: goneAccount.id,
    goneExpense: goneExpense.id,
    /** From before the app, so it has no entry */
    oldLoan: oldLoan.id,
    /** Added by the relative, and shared with the owner, who can manage it */
    sharedLoan: sharedLoan.id,
    limitAlert: limitAlert.id,
    costAlert: costAlert.id,
    cardAlert: cardAlert.id,
    /** About "sharedLoan", and about a repayment of it */
    sharedAlert: sharedAlert!.id,
    repaidAlert: repaidAlert!.id,
    /** About "received", and about someone who declined */
    invitedAlert: invitedAlert.id,
    answerAlert: answerAlert.id,
    invitation: invitation.id,
    /** To another household, for the owner to answer */
    received: received.id,
  }
}
