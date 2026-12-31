import type User from '#models/user'
import type Category from '#models/category'
import LimitCheck from '#models/limit_check'
import Notification from '#models/notification'
import PushDelivery from '#models/push_delivery'
import PushSubscription from '#models/push_subscription'
import env from '#start/env'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { setDefaultLimit } from '#services/planning/budget_service'
import { createEntry } from '#services/ledger/ledger_service'
import { runLimitCheck } from '#services/planning/limit_check_service'
import { pushKeys } from '#services/alerts/push_keys'
import { pushesSettled, startPushes, sweepPushes } from '#services/alerts/push_delivery_service'
import { resetPassword } from '#services/auth/user_account_service'
import { createAccount, createCategory, createPerson } from '#tests/helpers/ledger'
import { fakePushService } from '#tests/helpers/push'
import { memberFor } from '#tests/helpers/households'

async function subscriptionIds() {
  const rows = await PushSubscription.all()
  return rows.map((one) => one.id)
}

test.group('Web push delivery', (group) => {
  let person: User
  let other: User
  let bus: Category
  let cashId: number

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  // Before the rollback, which would fail what is still being sent
  group.each.setup(() => () => pushesSettled())
  group.each.setup(async () => {
    person = await createPerson()
    other = await createPerson()
    const cash = await createAccount({ type: 'cash' })
    cashId = cash.id
    bus = await createCategory({ name: 'Bus' })
    await setDefaultLimit(memberFor(person), bus.id, 200_00, {
      now: new Date('2026-01-15T06:00:00Z'),
    })
  })

  /** Saves an expense at the limit. Its check is yet to run. */
  async function expense() {
    await createEntry(
      {
        type: 'expense',
        amount: 250_00,
        date: '2026-03-10',
        note: 'Not for the push service',
        fromAccountId: cashId,
        categoryId: bus.id,
      },
      memberFor(person)
    )
    return LimitCheck.query().whereNull('doneAt').firstOrFail()
  }

  /** The whole of the worker's part */
  async function alert() {
    const check = await expense()
    await runLimitCheck(check.id)
    await pushesSettled()
  }

  /** A check whose process ends as soon as the alert is saved */
  async function saveOnly(check: LimitCheck) {
    // Only the claim uses it: saving has its own transaction
    const { rawQuery } = db
    db.rawQuery = () => {
      throw new Error('The worker has stopped')
    }
    try {
      return await runLimitCheck(check.id)
    } finally {
      db.rawQuery = rawQuery
    }
  }

  /** The sweep, once the wait for the next attempt is over */
  async function laterSweep() {
    await PushDelivery.query().update({ nextAttemptAt: new Date() })
    await sweepPushes()
    await pushesSettled()
  }

  test("sends the alert's text to every device, the spender's too", async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const devices = [service.device(), service.device(), service.device()]
    await devices[0].saveFor(person)
    await devices[1].saveFor(person)
    const third = await devices[2].saveFor(other)

    await alert()

    const { id } = await Notification.firstOrFail()
    for (const device of devices) {
      assert.deepEqual(device.messages(), [
        {
          title: 'Over the Bus limit',
          body: '৳250.00 of ৳200.00 spent in March 2026, ৳50.00 over. Ledger added ৳250.00 for Bus.',
          tag: `alert-${id}`,
        },
      ])
    }
    const [{ headers }] = devices[0].requests()
    assert.match(headers.authorization!, /^vapid t=/)
    assert.equal(headers.urgency, 'high')
    // Six hours from when the expense was saved
    assert.closeTo(Number(headers.ttl), 6 * 3600, 60)
    assert.lengthOf(await PushDelivery.all(), 0)
    await third.refresh()
    assert.isNotNull(third.lastUsedAt)
  })

  test('tries again only where it failed', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const [good, bad] = [service.device(), service.device()]
    await good.saveFor(person)
    await bad.saveFor(other)
    bad.answer(503)

    await alert()
    // Not due yet
    await sweepPushes()
    await pushesSettled()
    assert.lengthOf(bad.requests(), 1)

    bad.answer(201)
    await laterSweep()
    await laterSweep()

    assert.lengthOf(good.requests(), 1)
    assert.lengthOf(bad.requests(), 2)
    const [first, second] = bad.messages()
    assert.deepEqual(second, first)
  })

  test('sends what a crash left behind', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const device = service.device()
    await device.saveFor(person)
    const check = await expense()

    // The worker stops right after the commit: it saved the alert but sent nothing
    const [alerted] = await saveOnly(check)
    assert.lengthOf(device.requests(), 0)
    await sweepPushes()
    await pushesSettled()
    assert.deepEqual(
      device.messages().map(({ tag }) => tag),
      [`alert-${alerted.id}`]
    )

    // It stops while sending: the delivery is its own until the claim runs out
    const [next] = await saveOnly(await expense())
    await PushDelivery.query().update({
      attempts: 1,
      nextAttemptAt: DateTime.now().plus({ seconds: 30 }).toJSDate(),
    })
    await sweepPushes()
    await pushesSettled()
    assert.lengthOf(device.requests(), 1)
    await laterSweep()
    assert.deepEqual(
      device.messages().map(({ tag }) => tag),
      [`alert-${alerted.id}`, `alert-${next.id}`]
    )
    assert.lengthOf(await PushDelivery.all(), 0)
  })

  test('a delivery being sent is left alone by others', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const device = service.device()
    await device.saveFor(person)
    let finish = () => {}
    const asked = new Promise<void>((resolve) => {
      device.answer((response) => {
        finish = () => response.writeHead(201).end()
        resolve()
      })
    })
    const check = await expense()
    await runLimitCheck(check.id)
    await asked

    await startPushes()
    await sweepPushes()
    finish()
    await pushesSettled()

    assert.lengthOf(device.requests(), 1)
    assert.lengthOf(await PushDelivery.all(), 0)
  })

  test('{$self} from the push service removes the subscription')
    .with([404, 410])
    .run(async ({ assert, cleanup }, status) => {
      const service = await fakePushService(cleanup)
      const [gone, kept] = [service.device(), service.device()]
      await gone.saveFor(person)
      const { id } = await kept.saveFor(person)
      gone.answer(status)

      await alert()

      assert.deepEqual(await subscriptionIds(), [id])
      assert.lengthOf(await PushDelivery.all(), 0)
    })

  test('a new subscription is only removed if it is still gone later', async ({
    assert,
    cleanup,
  }) => {
    const service = await fakePushService(cleanup)
    const [early, gone] = [service.device(), service.device()]
    const { id } = await early.saveFor(person, DateTime.now())
    await gone.saveFor(person, DateTime.now())
    early.answer(410)
    gone.answer(410)

    await alert()
    assert.lengthOf(await subscriptionIds(), 2)

    early.answer(201)
    await PushSubscription.query().update({ createdAt: new Date('2026-01-01') })
    await laterSweep()
    assert.deepEqual(await subscriptionIds(), [id])
    assert.lengthOf(early.messages(), 2)
    assert.lengthOf(await PushDelivery.all(), 0)
  })

  test('{$self} keeps the subscription, and is given up after 5 attempts')
    .with([401, 403, 429, 500, 307])
    .run(async ({ assert, cleanup }, status) => {
      const service = await fakePushService(cleanup)
      const device = service.device()
      await device.saveFor(person)
      device.answer((response) => {
        response.writeHead(status, { Location: '/elsewhere' }).end('No')
      })

      await alert()
      for (let sweep = 0; sweep < 6; sweep++) await laterSweep()

      assert.lengthOf(device.requests(), 5)
      // A redirect is not followed
      assert.lengthOf(service.received, 5)
      assert.lengthOf(await PushSubscription.all(), 1)
      assert.lengthOf(await PushDelivery.all(), 0)
    })

  test('waits as long as the push service asks', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const device = service.device()
    await device.saveFor(person)
    device.answer((response) => {
      response.writeHead(429, { 'Retry-After': '1800' }).end()
    })

    await alert()

    const { nextAttemptAt } = await PushDelivery.firstOrFail()
    assert.closeTo(nextAttemptAt.diffNow('minutes').minutes, 30, 1)
  })

  test('a silent or broken push service holds up nobody', async ({ assert, cleanup }) => {
    const timeout = AbortSignal.timeout
    AbortSignal.timeout = () => timeout.call(AbortSignal, 100)
    cleanup(() => {
      AbortSignal.timeout = timeout
    })
    const service = await fakePushService(cleanup)
    const [good, silent, broken] = [service.device(), service.device(), service.device()]
    await silent.saveFor(person)
    silent.answer('hang')
    await broken.saveFor(person)
    broken.answer((response) => response.destroy())
    await good.saveFor(other)

    // Does not wait for the push services
    const check = await expense()
    await runLimitCheck(check.id)
    await pushesSettled()

    assert.lengthOf(good.requests(), 1)
    assert.lengthOf(await PushSubscription.all(), 3)
    assert.lengthOf(await PushDelivery.all(), 2)
  })

  test('an old alert is not sent', async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    const device = service.device()
    await device.saveFor(person)

    // The push service was down for hours
    device.answer(500)
    await alert()
    device.answer(201)
    await PushDelivery.query().update({ expiresAt: new Date(), nextAttemptAt: new Date() })
    await sweepPushes()
    await pushesSettled()
    assert.lengthOf(device.requests(), 1)
    assert.lengthOf(await PushDelivery.all(), 0)

    // The worker was: the alert is new, but its expense is from this morning
    const check = await expense()
    await check.merge({ createdAt: DateTime.now().minus({ hours: 6 }) }).save()
    await runLimitCheck(check.id)
    await pushesSettled()
    assert.lengthOf(await Notification.all(), 2)
    assert.lengthOf(device.requests(), 1)
    assert.lengthOf(await PushDelivery.all(), 0)
  })

  test('without keys, alerts are saved and nothing is sent', async ({ assert, cleanup }) => {
    const key = env.get('VAPID_PUBLIC_KEY')
    cleanup(() => env.set('VAPID_PUBLIC_KEY', key))
    const service = await fakePushService(cleanup)
    const device = service.device()
    await device.saveFor(person)

    env.set('VAPID_PUBLIC_KEY', '')
    assert.isNull(pushKeys())
    await alert()
    await sweepPushes()

    assert.lengthOf(await Notification.all(), 1)
    assert.lengthOf(await PushDelivery.all(), 0)
    assert.lengthOf(device.requests(), 0)

    // Another pair's public key is refused too
    env.set('VAPID_PUBLIC_KEY', device.subscription.keys.p256dh)
    assert.isNull(pushKeys())
  })

  test("a password reset removes all of the person's devices", async ({ assert, cleanup }) => {
    const service = await fakePushService(cleanup)
    await service.device().saveFor(person)
    await service.device().saveFor(person)
    const { id } = await service.device().saveFor(other)

    await resetPassword(person, { password: 'another-one', passwordConfirmation: 'another-one' })

    assert.deepEqual(await subscriptionIds(), [id])
  })
})
