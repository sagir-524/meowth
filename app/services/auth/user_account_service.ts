import User from '#models/user'
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { SessionCollection } from '@adonisjs/session'
import { errors as vineErrors } from '@vinejs/vine'
import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { confirming } from '#services/auth/confirmed_address_service'
import { endTokens, lockPerson } from '#services/auth/email_token_service'
import { provesAddress } from '#services/households/invitation_service'
import { closeStreamsOf } from '#services/system/live_stream_service'
import { clientNetwork, countTowards } from '#services/auth/rate_limit_service'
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
  return addUser(data, (user) => User.create({ ...user, emailVerifiedAt: DateTime.now() }))
}

/**
 * Adds someone who registered in the app, with an address that is still to be
 * verified. It is counted first, because the error for a taken address tells who
 * has an account. Throws "E_TOO_MANY_REQUESTS" at the limit.
 *
 * The hash of an open invitation's link proves the address it was sent to, so
 * that one is verified at once. Any other address is not.
 */
export async function registerUser(data: NewUser, ip: string, invitationLink: string | null) {
  await countTowards([
    {
      key: `register:${clientNetwork(ip)}`,
      requests: REGISTRATIONS_PER_IP,
      duration: '1 hour',
    },
  ])

  return addUser(data, async (fields) => {
    const isProved = await provesAddress(invitationLink, fields.email)

    return confirming(async (client, confirm) => {
      const user = await User.create({ ...fields, emailVerifiedAt: null }, { client })
      if (isProved) await confirm(user)
      return user
    })
  })
}

async function addUser(
  data: NewUser,
  create: (fields: Omit<NewUser, 'passwordConfirmation'>) => Promise<User>
) {
  const { fullName, email, password } = await createUserValidator.validate(data)

  try {
    return await create({ fullName, email, password })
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
 * their devices. It does not confirm their address.
 */
export async function resetPassword(
  user: User,
  data: { password: string; passwordConfirmation: string }
) {
  const { password } = await newPasswordValidator.validate(data)

  await db.transaction((client) => changePassword(user, password, client))

  await endSessions(user)
}

/**
 * The part of a password reset that the database holds. It also ends older links
 * to reset the password. Call "endSessions" once it is committed.
 */
export async function changePassword(
  user: User,
  password: string,
  client: TransactionClientContract
): Promise<void> {
  // Until the commit, no "Remember me" token or push subscription can be added
  await lockPerson(user.id, client)

  user.useTransaction(client)
  user.password = password
  await user.save()
  await client.from('remember_me_tokens').where('tokenable_id', user.id).delete()
  await client.from('push_subscriptions').where('user_id', user.id).delete()
  await endTokens(user, client, 'reset_password')
}

/**
 * Destroys every session tagged with the user, which sign-in does, and ends their
 * live streams. It never throws, as the password has changed or the login is deleted by
 * now: a session that stays is refused by its next request (see "isCurrentSession").
 */
export async function endSessions({ id }: Pick<User, 'id'>) {
  try {
    const sessions = await app.container.make(SessionCollection)

    for (const session of await sessions.tagged(String(id))) {
      await sessions.destroy(session.id)
    }
  } catch (error) {
    // The error itself can have session ids in it
    const { name, code } = error as Error & { code?: string }
    logger.error({ userId: id, error: { name, code } }, 'Could not end the sessions of a person')
  }

  closeStreamsOf(id)
}
