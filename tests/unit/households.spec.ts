import User from '#models/user'
import Account from '#models/account'
import Household from '#models/household'
import HouseholdMember from '#models/household_member'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { createCashAccountFor } from '#services/accounts/account_service'
import { deleteHousehold } from '#services/households/household_deletion_service'
import {
  createHousehold,
  findMember,
  householdsOf,
  joinHousehold,
  MAX_HOUSEHOLDS,
  switchHousehold,
} from '#services/households/household_service'
import { createOtherHousehold, createPerson, removePeople } from '#tests/helpers/households'
import { waitForLocks } from '#tests/helpers/ledger'
import HouseholdException from '#exceptions/household_exception'

const newcomer = (fullName = 'Sagir Ahmed Khan') => createPerson({ household: null, fullName })

async function openIdOf({ id }: User) {
  const { currentHouseholdId } = await User.findOrFail(id)
  return currentHouseholdId
}

const namesOf = async (user: User) => {
  const households = await householdsOf(user)
  return households.map(({ name }) => name)
}

async function cashNames(user: User) {
  const accounts = await Account.query().where('userId', user.id).orderBy('id')
  return accounts.map(({ name }) => name)
}

async function assertRefused(assert: Assert, message: string, write: () => Promise<unknown>) {
  const error = await write().then(
    () => null,
    (reason) => reason
  )
  assert.instanceOf(error, HouseholdException)
  assert.equal(error.message, message)
}

test.group('Households', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('the first one gives its creator a cash account and is opened', async ({ assert }) => {
    const person = await newcomer()

    const household = await createHousehold({ name: '  Home ' }, person)

    assert.equal(household.name, 'Home')
    assert.equal(household.ownerId, person.id)
    assert.equal(await openIdOf(person), household.id)
    const account = await Account.findByOrFail('userId', person.id)
    assert.equal(account.name, "Sagir's cash")
    assert.equal(account.type, 'cash')
    assert.equal(account.openingBalance, 0)
  })

  test('a second one is opened too, without another cash account', async ({ assert }) => {
    const person = await newcomer()
    await createHousehold({ name: 'Home' }, person)

    const office = await createHousehold({ name: 'Office' }, person)

    assert.equal(await openIdOf(person), office.id)
    assert.deepEqual(await namesOf(person), ['Home', 'Office'])
    assert.lengthOf(await cashNames(person), 1)
  })

  test('deleting the only one and creating another gives no more cash', async ({ assert }) => {
    const person = await newcomer()
    const again = async () => {
      const { id: householdId } = await createHousehold({ name: 'Home' }, person)
      await deleteHousehold('Home', { id: person.id, householdId })
    }
    await again()
    await again()
    assert.deepEqual(await cashNames(person), ["Sagir's cash"])

    // An archived one counts, and with none at all they get one again
    await Account.query().where('userId', person.id).update({ archivedAt: new Date() })
    await again()
    assert.lengthOf(await cashNames(person), 1)
    await Account.query().where('userId', person.id).delete()
    await again()
    assert.lengthOf(await cashNames(person), 1)
  })

  test('joining opens the household, and gives cash to a newcomer only', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const [first, settled] = [await newcomer(), await newcomer('Shanta')]
    await createHousehold({ name: 'Home' }, settled)

    for (const person of [first, settled]) await joinHousehold(household.id, person)

    assert.equal(await openIdOf(first), household.id)
    assert.equal(await openIdOf(settled), household.id)
    assert.deepEqual(await cashNames(first), ["Sagir's cash"])
    assert.deepEqual(await cashNames(settled), ["Shanta's cash"])
  })

  test('joining twice changes nothing', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const person = await newcomer()

    await joinHousehold(household.id, person)
    await joinHousehold(household.id, person)

    assert.lengthOf(await HouseholdMember.query().where('userId', person.id), 1)
    assert.lengthOf(await cashNames(person), 1)
    assert.equal(await openIdOf(person), household.id)
  })

  test('nobody joins one that does not exist')
    .with([0, -1, 1.5, Number.NaN, 2_147_483_647, 9_999_999_999])
    .run(async ({ assert }, id) => {
      const person = await newcomer()

      await assertRefused(assert, 'This household does not exist', () => joinHousehold(id, person))

      assert.lengthOf(await cashNames(person), 0)
    })

  test('switching opens one of the own households', async ({ assert }) => {
    const person = await newcomer()
    const home = await createHousehold({ name: 'Home' }, person)
    await createHousehold({ name: 'Office' }, person)

    const opened = await switchHousehold(home.id, person)

    assert.equal(opened.name, 'Home')
    assert.equal(await openIdOf(person), home.id)
  })

  test('nobody can open a household they do not belong to', async ({ assert }) => {
    const person = await createPerson()
    const { household } = await createOtherHousehold()
    const before = await openIdOf(person)

    for (const id of [household.id, 2_147_483_647, 9_999_999_999, Number.NaN]) {
      await assertRefused(assert, 'You do not belong to this household', () =>
        switchHousehold(id, person)
      )
    }

    assert.equal(await openIdOf(person), before)
  })

  test('PostgreSQL itself refuses to open one of someone else', async ({ assert }) => {
    const person = await createPerson()
    const { household } = await createOtherHousehold()

    await assert.rejects(
      () => person.merge({ currentHouseholdId: household.id }).save(),
      /users_current_household_foreign/
    )
  })

  test('without an open household, a person is in the one they joined first', async ({
    assert,
  }) => {
    const person = await createPerson()
    const first = person.currentHouseholdId!
    const { household } = await createOtherHousehold()
    await joinHousehold(household.id, person)

    // As when a membership ends: only the open household is cleared
    await HouseholdMember.query().where({ userId: person.id, householdId: household.id }).delete()

    assert.isNull(await openIdOf(person))
    assert.deepEqual(await findMember(person), { id: person.id, householdId: first })
  })

  test('finds the open household, or the given one of their own', async ({ assert }) => {
    const person = await createPerson()
    const first = person.currentHouseholdId!
    const office = await createHousehold({ name: 'Office' }, person)
    const { household: strange } = await createOtherHousehold()

    assert.deepEqual(await findMember(person), { id: person.id, householdId: office.id })
    assert.deepEqual(await findMember(person, first), { id: person.id, householdId: first })
    assert.deepEqual(await findMember(person, strange.id), {
      id: person.id,
      householdId: office.id,
    })
    assert.isNull(await findMember(await newcomer()))
  })

  test('can be part of a larger transaction', async ({ assert }) => {
    const person = await newcomer()

    await assert.rejects(
      () =>
        db.transaction(async (client) => {
          await createHousehold({ name: 'Home' }, person, { client })
          throw new Error('Something later failed')
        }),
      'Something later failed'
    )

    assert.lengthOf(await householdsOf(person), 0)
    assert.lengthOf(await cashNames(person), 0)
  })

  test('adds a number when they have an account with that name already', async ({ assert }) => {
    const [one, two] = [await newcomer('Sagir One'), await newcomer('sagir Two')]
    await Account.create({ name: "SAGIR'S CASH", type: 'bank', userId: one.id })

    // Only for someone without any account, so a household does not lead to it
    await db.transaction((client) => createCashAccountFor(one, client))
    await createHousehold({ name: 'Home' }, two)

    assert.deepEqual(await cashNames(one), ["SAGIR'S CASH", "Sagir's cash 2"])
    assert.deepEqual(await cashNames(two), ["sagir's cash"])
  })

  test('names the cash account after the email for a person without a name', async ({ assert }) => {
    const person = await createPerson({
      household: null,
      fullName: null,
      email: 'cash-nameless@example.com',
    })

    const account = await db.transaction((client) => createCashAccountFor(person, client))

    assert.equal(account.name, "cash-nameless's cash")
  })
})

const TOO_MANY =
  'You have created 5 households, which is the most you can. You can still join others by invitation'

/** Households that this person created, without what comes with them */
async function created(owner: User, count: number) {
  await Household.createMany(
    Array.from({ length: count }, (_, at) => ({ name: `Made ${at}`, ownerId: owner.id }))
  )
}

test.group('Households, the most a person can create', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('the fifth works and the sixth is refused', async ({ assert }) => {
    const person = await newcomer()
    await created(person, MAX_HOUSEHOLDS - 1)

    await createHousehold({ name: 'Fifth' }, person)
    await assertRefused(assert, TOO_MANY, () => createHousehold({ name: 'Sixth' }, person))

    assert.lengthOf(await Household.query().where('ownerId', person.id), 5)
  })

  test('those joined by invitation do not count, and can still be joined', async ({ assert }) => {
    const person = await newcomer()
    const theirs = []
    for (let at = 0; at < MAX_HOUSEHOLDS; at++) theirs.push(await createOtherHousehold(`${at}`))
    for (const { household } of theirs) await joinHousehold(household.id, person)

    await created(person, MAX_HOUSEHOLDS - 1)
    await createHousehold({ name: 'Fifth' }, person)

    const last = await createOtherHousehold('Last')
    await joinHousehold(last.household.id, person)
    assert.equal(await openIdOf(person), last.household.id)
  })
})

test.group('Households and an address that is not confirmed', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('someone can neither create nor join one', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    const stranger = await createPerson({ household: null, emailVerifiedAt: null })
    const message = 'Confirm your email address first'

    await assertRefused(assert, message, () => createHousehold({ name: 'Home' }, stranger))
    await assertRefused(assert, message, () => joinHousehold(household.id, stranger))

    assert.deepEqual(await namesOf(stranger), [])
    assert.isNull(await openIdOf(stranger))
  })
})

test.group('Households, committed', () => {
  test('two first households at once give one cash account', async ({ assert, cleanup }) => {
    const person = await newcomer()
    cleanup(async () => {
      await Account.query().where('userId', person.id).delete()
      await removePeople(person.id)
    })

    // Holds the person's row, so that both are surely waiting at the same time
    const client = await db.transaction()
    await client.from('users').where('id', person.id).forUpdate().select('id')
    const both = Promise.all([
      createHousehold({ name: 'One' }, person),
      createHousehold({ name: 'Two' }, person),
    ])
    await waitForLocks(2)
    await client.commit()
    await both

    assert.lengthOf(await householdsOf(person), 2)
    assert.lengthOf(await cashNames(person), 1)
  })

  test('two at once at the limit give only one more', async ({ assert, cleanup }) => {
    const person = await newcomer()
    cleanup(async () => {
      await Account.query().where('userId', person.id).delete()
      await removePeople(person.id)
    })
    await created(person, MAX_HOUSEHOLDS - 1)

    const client = await db.transaction()
    await client.from('users').where('id', person.id).forUpdate().select('id')
    const both = Promise.allSettled([
      createHousehold({ name: 'One' }, person),
      createHousehold({ name: 'Two' }, person),
    ])
    await waitForLocks(2)
    await client.commit()
    const results = await both

    assert.sameMembers(
      results.map(({ status }) => status),
      ['fulfilled', 'rejected']
    )
    const refused = results.find((result) => result.status === 'rejected')!
    assert.instanceOf((refused as PromiseRejectedResult).reason, HouseholdException)
    assert.lengthOf(await Household.query().where('ownerId', person.id), MAX_HOUSEHOLDS)
  })

  test('creates no household when the cash account fails', async ({ assert, cleanup }) => {
    const person = await newcomer('Refused Test')
    cleanup(() => removePeople(person.id))
    await db.rawQuery(
      `alter table accounts add constraint test_refuses_cash check (name <> 'Refused''s cash')`
    )
    cleanup(() => db.rawQuery('alter table accounts drop constraint test_refuses_cash'))

    await assert.rejects(() => createHousehold({ name: 'Home' }, person))

    assert.lengthOf(await Household.query().where('ownerId', person.id), 0)
    assert.isNull(await openIdOf(person))
  })
})
