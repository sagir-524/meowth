import type User from '#models/user'
import Notification from '#models/notification'
import NotificationRecipient from '#models/notification_recipient'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import {
  PER_PAGE,
  listNotifications,
  markAllRead,
  markRead,
  unreadCount,
} from '#services/alerts/notification_service'
import { createPerson } from '#tests/helpers/ledger'

/** Notifications for these people, oldest first */
async function notify(people: User[], count: number) {
  const made: Notification[] = []
  for (let number = 1; number <= count; number++) {
    const notification = await Notification.create({
      kind: 'limit',
      householdId: people[0].currentHouseholdId,
      categoryName: `Category ${number}`,
      expenseCategoryName: 'Groceries',
      amount: 100,
      total: 1_000,
      limitAmount: 900,
      month: '2026-03',
      createdBy: people[0].id,
    })
    for (const { id } of people) {
      await NotificationRecipient.create({ notificationId: notification.id, userId: id })
    }
    made.push(notification)
  }

  return made
}

test.group('Notifications', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('are listed newest first, in pages', async ({ assert }) => {
    const person = await createPerson()
    const made = await notify([person], PER_PAGE + 2)
    const newest = made.map(({ id }) => id).reverse()
    const ids = async (page?: number) => {
      const { items } = await listNotifications(person, page)
      return items.map(({ notification }) => notification.id)
    }

    assert.deepEqual(await ids(), newest.slice(0, PER_PAGE))
    assert.deepEqual(await ids(2), newest.slice(PER_PAGE))

    // Pages that do not exist give the nearest one
    const { items, pagination } = await listNotifications(person, 99)
    assert.lengthOf(items, 2)
    assert.deepEqual(pagination, { page: 2, lastPage: 2, total: PER_PAGE + 2 })
    assert.equal(items[0].notification.creator.id, person.id)
    assert.deepEqual(await ids(0), await ids(1))
  })

  test('are read by each person alone', async ({ assert }) => {
    const [person, other] = [await createPerson(), await createPerson()]
    const [first, second] = await notify([person, other], 3)

    await markRead(person, first.id)
    assert.equal(await unreadCount(person), 2)
    assert.equal(await unreadCount(other), 3)

    const { items } = await listNotifications(person)
    assert.deepEqual(
      items.map(({ readAt }) => readAt !== null),
      [false, false, true]
    )

    await markAllRead(person)
    assert.equal(await unreadCount(person), 0)
    assert.equal(await unreadCount(other), 3)

    // The time it was first read stays
    const readAt = async () => {
      const row = await NotificationRecipient.query()
        .where({ userId: person.id, notificationId: second.id })
        .firstOrFail()
      return row.readAt!.toMillis()
    }
    const before = await readAt()
    await markRead(person, second.id)
    assert.equal(await readAt(), before)
  })

  test('that a person never got are neither listed nor marked', async ({ assert }) => {
    const [person, late] = [await createPerson(), await createPerson()]
    const [notification] = await notify([person], 1)

    for (const id of [notification.id, 0, -1, 1.5, 2_147_483_648]) await markRead(late, id)

    assert.equal(await unreadCount(late), 0)
    assert.equal(await unreadCount(person), 1)
    const { items, pagination } = await listNotifications(late)
    assert.lengthOf(items, 0)
    assert.deepEqual(pagination, { page: 1, lastPage: 1, total: 0 })
  })
})
