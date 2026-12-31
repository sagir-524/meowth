import User, { displayNameSql } from '#models/user'
import Account from '#models/account'
import Household from '#models/household'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import hash from '@adonisjs/core/services/hash'
import { errors } from '@vinejs/vine'
import UserCreate from '../../commands/user_create.js'
import UserResetPassword from '../../commands/user_reset_password.js'
import UserSeeder from '#database/seeders/user_seeder'
import { createUser, findUserByEmail, resetPassword } from '#services/auth/user_account_service'
import {
  createHousehold,
  householdsOf,
  joinHousehold,
} from '#services/households/household_service'

const email = 'accounts@example.com'
const valid = {
  fullName: 'Account Test',
  email,
  password: 'secret-password',
  passwordConfirmation: 'secret-password',
}

async function messagesOf(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    if (error instanceof errors.E_VALIDATION_ERROR) {
      return error.messages.map((one: { message: string }) => one.message)
    }
    throw error
  }
  return []
}

/** Their cash accounts and households first, which would otherwise keep them */
async function deleteTestUser() {
  await Account.query().delete()
  await Household.query().delete()
  await User.query().where('email', email).orWhereILike('email', 'seeded-%@example.com').delete()
}

async function cashAccountName(userId: number) {
  const account = await Account.findByOrFail('userId', userId)
  return account.name
}

test.group('User accounts', (group) => {
  group.each.setup(() => deleteTestUser)

  test('creates a user with a lower case email and a hashed password', async ({ assert }) => {
    const user = await createUser({ ...valid, email: '  Accounts@EXAMPLE.com ' })

    assert.equal(user.email, email)
    assert.equal(user.fullName, 'Account Test')
    assert.notEqual(user.password, valid.password)
    assert.isTrue(await hash.verify(user.password, valid.password))
    // Whoever runs the server vouches for the address
    assert.isNotNull(user.emailVerifiedAt)
  })

  test('is named the same in SQL as on the model', async ({ assert }) => {
    for (const fullName of ['Account Test', '', null]) {
      const user = await createUser(valid)
      await user.merge({ fullName }).save()
      const [row] = await db
        .from('users')
        .where('id', user.id)
        .select(db.raw(`${displayNameSql} as name`))

      assert.equal(row.name, user.displayName)
      await user.delete()
    }
  })

  test('puts the person in no household, without an account', async ({ assert }) => {
    const user = await createUser(valid)

    await user.refresh()
    assert.isNull(user.currentHouseholdId)
    assert.lengthOf(await householdsOf(user), 0)
    assert.isNull(await Account.findBy('userId', user.id))
  })

  test('refuses a duplicate email in any case', async ({ assert }) => {
    await createUser(valid)

    assert.deepEqual(await messagesOf(createUser({ ...valid, email: 'ACCOUNTS@example.com' })), [
      'An account with this email already exists',
    ])
  })

  test('gives the same error when someone else is faster', async ({ assert }) => {
    // None is there when the validator looks
    const messages = await Promise.all([
      messagesOf(createUser(valid)),
      messagesOf(createUser(valid)),
    ])

    assert.sameDeepMembers(messages, [[], ['An account with this email already exists']])
    assert.lengthOf(await User.query().where('email', email), 1)
  })

  test('refuses {$self.problem}')
    .with([
      { problem: 'an empty name', fields: { fullName: '   ' } },
      { problem: 'a bad email', fields: { email: 'not-an-email' } },
      { problem: 'a short password', fields: { password: 'short', passwordConfirmation: 'short' } },
      {
        problem: 'a long password',
        fields: { password: 'x'.repeat(33), passwordConfirmation: 'x'.repeat(33) },
      },
      {
        problem: 'a password ending in a space',
        fields: { password: 'secret-password ', passwordConfirmation: 'secret-password ' },
      },
      { problem: 'a wrong confirmation', fields: { passwordConfirmation: 'something-else' } },
    ])
    .run(async ({ assert }, { fields }) => {
      assert.isNotEmpty(await messagesOf(createUser({ ...valid, ...fields })))
      assert.isNull(await User.findBy('email', email))
    })

  test('finds a user by email in any case', async ({ assert }) => {
    const user = await createUser(valid)

    const found = await findUserByEmail('Accounts@Example.com')

    assert.equal(found?.id, user.id)
    assert.isNull(await findUserByEmail('nobody@example.com'))
  })

  test('keeps the old password when the new one is invalid', async ({ assert }) => {
    const user = await createUser(valid)

    const messages = await messagesOf(
      resetPassword(user, { password: 'short', passwordConfirmation: 'short' })
    )

    assert.isNotEmpty(messages)
    await user.refresh()
    assert.isTrue(await hash.verify(user.password, valid.password))
  })
})

test.group('User commands', (group) => {
  group.each.setup(async () => {
    const ace = await app.container.make('ace')
    ace.ui.switchMode('raw')

    return async () => {
      ace.ui.switchMode('normal')
      await deleteTestUser()
    }
  })

  async function userCreate(confirmation = valid.password) {
    const ace = await app.container.make('ace')
    const command = await ace.create(UserCreate, [])
    command.prompt.trap('Full name').replyWith(valid.fullName)
    command.prompt.trap('Email').replyWith(email)
    command.prompt.trap('Password').replyWith(valid.password)
    command.prompt.trap('Confirm password').replyWith(confirmation)
    await command.exec()

    return command
  }

  async function userResetPassword(address: string, next = 'another-password') {
    const ace = await app.container.make('ace')
    const command = await ace.create(UserResetPassword, [])
    command.prompt.trap('Email').replyWith(address)
    // An unused trap fails the test, and an unknown email is never asked for a password
    if (address === email) {
      command.prompt.trap('New password').replyWith(next)
      command.prompt.trap('Confirm password').replyWith(next)
    }
    await command.exec()

    return command
  }

  test('user:create creates the account without printing the password', async ({ assert }) => {
    const command = await userCreate()

    command.assertExitCode(0)
    const user = await User.findByOrFail('email', email)
    assert.lengthOf(await householdsOf(user), 0)
    assert.notInclude(JSON.stringify(command.logger.getLogs()), valid.password)
  })

  test('user:create exits with an error for invalid input', async ({ assert }) => {
    const command = await userCreate('something-else')

    command.assertExitCode(1)
    assert.isNull(await User.findBy('email', email))
  })

  test('user:reset-password changes the password', async ({ assert }) => {
    const user = await createUser(valid)

    const command = await userResetPassword(email)

    command.assertExitCode(0)
    await user.refresh()
    assert.isTrue(await hash.verify(user.password, 'another-password'))
    assert.notInclude(JSON.stringify(command.logger.getLogs()), 'another-password')
  })

  test('user:reset-password exits with an error for an unknown email', async () => {
    const command = await userResetPassword('nobody@example.com')

    command.assertExitCode(1)
  })
})

test.group('User seeder', (group) => {
  group.each.setup(async () => {
    const ace = await app.container.make('ace')
    const { people } = UserSeeder
    ace.ui.switchMode('raw')
    UserSeeder.people = [{ fullName: valid.fullName, email }]

    return async () => {
      ace.ui.switchMode('normal')
      UserSeeder.people = people
      await deleteTestUser()
    }
  })

  const secondPerson = { fullName: 'Second Test', email: 'seeded-second@example.com' }

  /** Those of the seeder's list, in its order */
  const people = () =>
    Promise.all(UserSeeder.people.map((person) => User.findByOrFail('email', person.email)))

  async function householdIds(user: User) {
    const households = await householdsOf(user)
    return households.map(({ id }) => id)
  }

  async function seedSecond() {
    const ace = await app.container.make('ace')
    ace.prompt.trap('Password for Second Test').replyWith(valid.password)
    ace.prompt.trap('Confirm password for Second Test').replyWith(valid.password)
    await new UserSeeder(db.connection()).run()
  }

  async function seedTwo() {
    UserSeeder.people.push(secondPerson)
    const ace = await app.container.make('ace')
    ace.prompt.trap('Password for Account Test').replyWith(valid.password)
    ace.prompt.trap('Confirm password for Account Test').replyWith(valid.password)
    await seedSecond()
  }

  async function seed(confirmation = valid.password) {
    const ace = await app.container.make('ace')
    ace.prompt.trap('Password for Account Test').replyWith(valid.password)
    ace.prompt.trap('Confirm password for Account Test').replyWith(confirmation)
    await new UserSeeder(db.connection()).run()
  }

  test('creates the listed people with the typed password', async ({ assert }) => {
    await seed()

    const user = await User.findByOrFail('email', email)
    assert.isTrue(await hash.verify(user.password, valid.password))
    assert.isNotNull(user.emailVerifiedAt)
    assert.equal(await cashAccountName(user.id), "Account's cash")
  })

  test('puts everyone in one household, which the first owns', async ({ assert }) => {
    await seedTwo()

    const [first, second] = await people()
    const [home] = await Household.all()
    assert.lengthOf(await Household.all(), 1)
    assert.equal(home.name, 'Home')
    assert.equal(home.ownerId, first.id)
    assert.deepEqual([first.currentHouseholdId, second.currentHouseholdId], [home.id, home.id])
    assert.equal(await cashAccountName(second.id), "Second's cash")
  })

  test('changes nothing when it runs again', async ({ assert }) => {
    await seedTwo()
    const [first, second] = await people()
    // The one they have open is not the one that was seeded
    const office = await createHousehold({ name: 'Office' }, second)

    await new UserSeeder(db.connection()).run()

    const [firstNow, secondNow] = await people()
    assert.equal(firstNow.currentHouseholdId, first.currentHouseholdId)
    assert.equal(secondNow.currentHouseholdId, office.id)
    assert.lengthOf(await Household.all(), 2)
    assert.lengthOf(await Account.all(), 2)
  })

  test('adds a new person to the household of those who are there', async ({ assert }) => {
    const first = await createUser(valid)
    const home = await createHousehold({ name: 'Our home' }, first)
    UserSeeder.people.push(secondPerson)

    await seedSecond()

    const [, second] = await people()
    assert.deepEqual(await householdIds(second), [home.id])
  })

  test('adds nobody to a household that the first only joined', async ({ assert }) => {
    const first = await createUser(valid)
    const stranger = await createUser({ ...valid, email: 'seeded-stranger@example.com' })
    const theirs = await createHousehold({ name: 'Theirs' }, stranger)
    await joinHousehold(theirs.id, first)
    UserSeeder.people.push(secondPerson)

    await seedSecond()

    const [, second] = await people()
    assert.notDeepEqual(await householdIds(second), [theirs.id])
    assert.deepEqual(await householdIds(first), [theirs.id])
  })

  test('skips people who have an account, without asking for a password', async ({ assert }) => {
    const user = await createUser(valid)

    // Without a trap, a prompt would wait for input and time out
    await new UserSeeder(db.connection()).run()

    assert.lengthOf(await User.query().where('email', email), 1)
    await user.refresh()
    assert.isTrue(await hash.verify(user.password, valid.password))
  })

  test('says what is wrong with a password', async ({ assert }) => {
    await assert.rejects(() => seed('something-else'), `${email}: The passwords do not match`)
    assert.isNull(await User.findBy('email', email))
  })
})
