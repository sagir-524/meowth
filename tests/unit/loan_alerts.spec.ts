import type Account from '#models/account'
import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import PushDelivery from '#models/push_delivery'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { setAccess } from '#services/access/account_sharing_service'
import { deliverAlerts } from '#services/alerts/alert_delivery_service'
import { today } from '#utils/dates'
import { saveRepaidAlert } from '#services/loans/loan_alert_service'
import { setSharing } from '#services/loans/loan_sharing_service'
import { addRepayment, createLoan, deleteLoan } from '#services/loans/loan_service'
import { listNotifications, unreadCount } from '#services/alerts/notification_service'
import { pushesSettled, sweepPushes } from '#services/alerts/push_delivery_service'
import type { Member } from '#services/households/member'
import type User from '#models/user'
import {
  createOtherHousehold,
  createPerson,
  enter,
  leave,
  memberFor,
} from '#tests/helpers/households'
import { createAccount, giveAccess } from '#tests/helpers/ledger'
import { fakePushService } from '#tests/helpers/push'

const lending = (account: Account | null, amount = 5_000) => ({
  ...{ person: 'Rahim', direction: 'lent' as const, amount, date: today() },
  ...{ dueOn: null, note: null, accountId: account?.id ?? null, predatesApp: account === null },
})

const shared = ({ id }: User) => ({ userId: id, shared: true, manage: false })
const managing = ({ id }: User) => ({ userId: id, shared: true, manage: true })
const only = (...people: ReturnType<typeof shared>[]) => ({ everyone: false, people })
const everyone = { everyone: true, people: [] }

/** Ann added a loan from her account. Nobody else has a right on that. */
async function setup() {
  const ann = await createPerson({ fullName: 'Ann' })
  const ben = await createPerson({ fullName: 'Ben' })
  const cat = await createPerson({ fullName: 'Cat' })
  const bank = await createAccount({ name: 'Bank', userId: ann.id, openingBalance: 90_000 })
  const [asAnn, asBen, asCat] = [ann, ben, cat].map(memberFor)
  const { loan } = await createLoan(lending(bank), asAnn)

  return { ann, ben, cat, asAnn, asBen, asCat, bank, loan }
}

/** As the request that records it will: the alert is saved with the repayment */
function repay(loanId: number, amount: number, member: Member, account: Account) {
  return db.transaction(async (client) => {
    const input = { amount, date: today(), accountId: account.id, note: null }
    const entry = await addRepayment(loanId, input, member, { client })
    return saveRepaidAlert(entry, member, client)
  })
}

const recipientsOf = async (alert: Notification | null) => {
  const rows = await NotificationRecipient.query()
    .where('notificationId', alert!.id)
    .orderBy('userId')
  return rows.map(({ userId }) => userId)
}

/** The ids of what a person has on their list, newest first */
const listed = async (user: User) => {
  const { items } = await listNotifications(user)
  return items.map(({ notification }) => notification.id)
}

const columns = ({ kind, name, amount, outstanding, createdBy, loanId }: Notification) => ({
  ...{ kind, name, amount, outstanding, createdBy, loanId },
})

test.group('Alerts of loans', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  // Before the rollback, which would fail what is still being sent
  group.each.setup(() => () => pushesSettled())

  test('tells only those who are new to a shared loan, never whoever shared it', async ({
    assert,
  }) => {
    const { ann, ben, cat, asAnn, asBen, loan } = await setup()

    const first = await setSharing(loan.id, only(managing(ben)), asAnn)
    assert.deepEqual(first.added, [ben.id])
    assert.deepEqual(columns(first.alert!), {
      ...{ kind: 'loan_shared', name: 'Rahim', amount: 5_000, outstanding: 5_000 },
      ...{ createdBy: ann.id, loanId: loan.id },
    })
    assert.equal(first.alert!.householdId, loan.householdId)
    assert.deepEqual(await recipientsOf(first.alert), [ben.id])

    const second = await setSharing(loan.id, only(managing(ben), shared(cat)), asBen)
    assert.deepEqual(await recipientsOf(second.alert), [cat.id])
  })

  test('says nothing when nobody is new', async ({ assert }) => {
    const { ben, cat, asAnn, loan } = await setup()
    await setSharing(loan.id, only(shared(ben), shared(cat)), asAnn)
    const before = await Notification.all()

    // A right changed, the same again, and sharing taken away
    for (const input of [
      only(managing(ben), shared(cat)),
      only(managing(ben), shared(cat)),
      everyone,
      only(shared(cat)),
      only(),
    ]) {
      const { alert } = await setSharing(loan.id, input, asAnn)
      assert.isNull(alert)
    }
    assert.lengthOf(await Notification.all(), before.length)
  })

  test('tells what is still owed, which may be nothing', async ({ assert }) => {
    const { ben, asAnn, bank, loan } = await setup()
    await repay(loan.id, 1_000, asAnn, bank)

    const { alert } = await setSharing(loan.id, only(shared(ben)), asAnn)
    assert.deepEqual([alert!.amount, alert!.outstanding], [5_000, 4_000])

    await setSharing(loan.id, only(), asAnn)
    await repay(loan.id, 4_000, asAnn, bank)
    const again = await setSharing(loan.id, only(shared(ben)), asAnn)
    assert.deepEqual([again.alert!.amount, again.alert!.outstanding], [5_000, 0])
  })

  test('tells of a repayment everyone who sees the loan but whoever recorded it', async ({
    assert,
  }) => {
    const { ann, ben, cat, asAnn, asBen, bank, loan } = await setup()
    // Nobody but Ann sees it yet
    assert.isNull(await repay(loan.id, 500, asAnn, bank))

    // Ben by the share, Cat by the account
    await setSharing(loan.id, only(shared(ben)), asAnn)
    await giveAccess(bank, cat, { view: true })
    const own = await createAccount({ userId: ben.id })

    const alert = await repay(loan.id, 1_000, asBen, own)
    assert.deepEqual(columns(alert!), {
      ...{ kind: 'loan_repaid', name: 'Rahim', amount: 1_000, outstanding: 3_500 },
      ...{ createdBy: ben.id, loanId: loan.id },
    })
    assert.deepEqual(await recipientsOf(alert), [ann.id, cat.id])

    const last = await repay(loan.id, 3_500, asAnn, bank)
    assert.equal(last!.outstanding, 0)
    assert.deepEqual(await recipientsOf(last), [ben.id, cat.id])

    // Whoever sees it only by the account loses the news with that right
    await setAccess(bank.id, cat.id, { view: false, spend: false, manage: false }, asAnn)
    assert.deepEqual(await listed(cat), [])
  })

  test('works for a loan from before the app', async ({ assert }) => {
    const { ann, ben, cat, asAnn, asBen } = await setup()
    const { loan } = await createLoan(lending(null), asAnn)
    await setSharing(loan.id, only(shared(cat), shared(ben)), asAnn)
    const own = await createAccount({ userId: ben.id })

    const alert = await repay(loan.id, 1_000, asBen, own)
    assert.deepEqual(await recipientsOf(alert), [ann.id, cat.id])
  })

  test('is gone while the loan is not theirs to see, and back after', async ({
    assert,
    cleanup,
  }) => {
    const { ben, asAnn, loan } = await setup()
    const service = await fakePushService(cleanup)
    const phone = service.device()
    await phone.saveFor(ben)
    const { alert } = await setSharing(loan.id, only(shared(ben)), asAnn)
    assert.deepEqual(await listed(ben), [alert!.id])
    assert.equal(await unreadCount(ben), 1)
    assert.lengthOf(await PushDelivery.all(), 1)

    await setSharing(loan.id, only(), asAnn)

    assert.deepEqual(await listed(ben), [])
    assert.equal(await unreadCount(ben), 0)
    await sweepPushes()
    await pushesSettled()
    assert.lengthOf(phone.requests(), 0)
    assert.lengthOf(await PushDelivery.all(), 0)

    const again = await setSharing(loan.id, only(shared(ben)), asAnn)
    assert.deepEqual(await listed(ben), [again.alert!.id, alert!.id])
    assert.equal(await unreadCount(ben), 2)
  })

  test('is sent to the devices of those it is for', async ({ assert, cleanup }) => {
    const { ben, asAnn, loan } = await setup()
    const service = await fakePushService(cleanup)
    const phone = service.device()
    await phone.saveFor(ben)

    const { alert } = await setSharing(loan.id, only(shared(ben)), asAnn)
    await deliverAlerts([alert!])
    await pushesSettled()

    assert.deepEqual(phone.messages(), [
      {
        title: 'Loan with Rahim shared with you',
        body: 'Ann shared it. ৳50.00 of ৳50.00 is still owed.',
        tag: `alert-${alert!.id}`,
      },
    ])
  })

  test('names the household only to someone in several', async ({ assert }) => {
    const { ben, cat, asAnn, loan } = await setup()
    const { household } = await createOtherHousehold('Office')
    await enter(ben, household)
    await setSharing(loan.id, only(shared(ben), shared(cat)), asAnn)

    async function nameFor(user: User) {
      const { items } = await listNotifications(user)
      return items[0].householdName
    }
    assert.isNotNull(await nameFor(ben))
    assert.isNull(await nameFor(cat))
  })

  test('is not for whoever added the loan once they have left', async ({ assert }) => {
    const { ben, cat } = await setup()
    const [asBen, asCat] = [ben, cat].map(memberFor)
    const { loan } = await createLoan(lending(null), asBen)
    await setSharing(loan.id, only(managing(cat)), asBen)
    const own = await createAccount({ userId: cat.id })
    await repay(loan.id, 1_000, asCat, own)
    assert.lengthOf(await listed(ben), 1)

    await leave(ben)

    assert.lengthOf(await listed(ben), 0)
    assert.isNull(await repay(loan.id, 1_000, asCat, own))
    assert.lengthOf(await listed(cat), 1)
  })

  test('goes with the loan', async ({ assert }) => {
    const { ben, asAnn, loan } = await setup()
    const { alert } = await setSharing(loan.id, only(shared(ben)), asAnn)

    await deleteLoan(loan.id, asAnn)

    assert.isNull(await Notification.find(alert!.id))
  })
})
