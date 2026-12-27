import User from '#models/user'
import { createCashAccountFor } from '#services/accounts'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { SessionCollection } from '@adonisjs/session'
import { createUserValidator, emailValidator, newPasswordValidator } from '#validators/user'

/**
 * Account management used by the "user:*" ace commands. There is no public
 * sign-up.
 */

export async function createUser(data: {
  fullName: string
  email: string
  password: string
  passwordConfirmation: string
}) {
  const { fullName, email, password } = await createUserValidator.validate(data)

  // Nobody is left without a cash account if the second insert fails
  return db.transaction(async (client) => {
    const user = await User.create({ fullName, email, password }, { client })
    await createCashAccountFor(user, client)

    return user
  })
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
