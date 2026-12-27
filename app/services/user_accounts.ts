import User from '#models/user'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { SessionCollection } from '@adonisjs/session'
import { errors as vineErrors } from '@vinejs/vine'
import { DateTime } from 'luxon'
import { clientNetwork, countTowards } from '#services/rate_limits'
import {
  createUserValidator,
  EMAIL_TAKEN,
  emailValidator,
  newPasswordValidator,
} from '#validators/user'

/**
 * Accounts of people. They are made by registering, or on the server with the
 * "user:*" ace commands and the seeder.
 */

type NewUser = {
  fullName: string
  email: string
  password: string
  passwordConfirmation: string
}

/** Within an hour, those refused because the email is taken included */
export const REGISTRATIONS_PER_IP = 10

/**
 * Adds a person, for whom whoever runs the server vouches: their address counts
 * as verified. They belong to no household until they create or join one.
 */
export async function createUser(data: NewUser) {
  return addUser(data, { emailVerifiedAt: DateTime.now() })
}

/**
 * Adds someone who registered in the app, with an address that is still to be
 * verified. It is counted first, because the error for a taken address tells who
 * has an account. Throws "E_TOO_MANY_REQUESTS" at the limit.
 */
export async function registerUser(data: NewUser, ip: string) {
  await countTowards([
    {
      key: `register:${clientNetwork(ip)}`,
      requests: REGISTRATIONS_PER_IP,
      duration: '1 hour',
    },
  ])

  return addUser(data, { emailVerifiedAt: null })
}

async function addUser(data: NewUser, verified: Pick<User, 'emailVerifiedAt'>) {
  const { fullName, email, password } = await createUserValidator.validate(data)

  try {
    return await User.create({ fullName, email, password, ...verified })
  } catch (error) {
    // Someone else took the address since the validator looked
    if ((error as { constraint?: string }).constraint !== 'users_email_unique') throw error
    throw new vineErrors.E_VALIDATION_ERROR([
      { field: 'email', message: EMAIL_TAKEN, rule: 'database.unique' },
    ])
  }
}

export async function findUserByEmail(value: string) {
  const { email } = await emailValidator.validate({ email: value })

  return User.findBy('email', email)
}

/**
 * Sets a new password, signs the person out everywhere and stops web push to
 * their devices.
 */
export async function resetPassword(
  user: User,
  data: { password: string; passwordConfirmation: string }
) {
  const { password } = await newPasswordValidator.validate(data)

  await db.transaction(async (trx) => {
    user.useTransaction(trx)
    user.password = password
    await user.save()
    await trx.from('remember_me_tokens').where('tokenable_id', user.id).delete()
    await trx.from('push_subscriptions').where('user_id', user.id).delete()
  })

  await endSessions(user)
}

/**
 * Destroys every session tagged with the user. Sessions are tagged at sign-in.
 */
async function endSessions(user: User) {
  const sessions = await app.container.make(SessionCollection)

  for (const session of await sessions.tagged(String(user.id))) {
    await sessions.destroy(session.id)
  }
}
