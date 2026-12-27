import User from '#models/user'
import Account from '#models/account'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import hash from '@adonisjs/core/services/hash'
import { errors } from '@vinejs/vine'
import UserCreate from '../../commands/user_create.js'
import UserResetPassword from '../../commands/user_reset_password.js'
import UserSeeder from '#database/seeders/user_seeder'
import { createUser, findUserByEmail, resetPassword } from '#services/user_accounts'
import { createCashAccountFor } from '#services/accounts'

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

/** Their cash accounts first, which would otherwise keep them */
async function deleteTestUser() {
  await Account.query().delete()
  await User.query().where('email', email).orWhereILike('email', 'cash-%@example.com').delete()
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
  })

  test("creates the person's cash account, named after the first name", async ({ assert }) => {
    const user = await createUser({ ...valid, fullName: 'Sagir Ahmed Khan' })

    const account = await Account.findByOrFail('userId', user.id)

    assert.equal(account.name, "Sagir's cash")
    assert.equal(account.type, 'cash')
    assert.equal(account.openingBalance, 0)
  })

  test('adds a number when the name is taken', async ({ assert }) => {
    const owner = await User.create({ email: 'cash-owner@example.com', password: 'password' })
    await Account.create({ name: "SAGIR'S CASH", type: 'bank', userId: owner.id })
    const one = await createUser({ ...valid, fullName: 'Sagir One' })
    const two = await createUser({
      ...valid,
      fullName: 'sagir Two',
      email: 'cash-two@example.com',
    })

    assert.equal(await cashAccountName(one.id), "Sagir's cash 2")
    assert.equal(await cashAccountName(two.id), "sagir's cash 3")
  })

  test('names the account after the email for a person without a name', async ({ assert }) => {
    const person = await User.create({ email: 'cash-nameless@example.com', password: 'password' })

    const account = await db.transaction((client) => createCashAccountFor(person, client))

    assert.equal(account.name, "cash-nameless's cash")
  })

  test('creates no user when the cash account fails', async ({ assert, cleanup }) => {
    await db.rawQuery(
      `alter table accounts add constraint test_refuses_cash check (name <> 'Account''s cash')`
    )
    cleanup(() => db.rawQuery('alter table accounts drop constraint test_refuses_cash'))

    await assert.rejects(() => createUser(valid))

    assert.isNull(await User.findBy('email', email))
  })

  test('refuses a duplicate email in any case', async ({ assert }) => {
    await createUser(valid)

    assert.deepEqual(await messagesOf(createUser({ ...valid, email: 'ACCOUNTS@example.com' })), [
      'An account with this email already exists',
    ])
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
    assert.isNotNull(await User.findBy('email', email))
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
    assert.equal(await cashAccountName(user.id), "Account's cash")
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
