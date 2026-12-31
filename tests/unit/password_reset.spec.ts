import User from '#models/user'
import EmailToken from '#models/email_token'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import hash from '@adonisjs/core/services/hash'
import limiter from '@adonisjs/limiter/services/main'
import testUtils from '@adonisjs/core/services/test_utils'
import { errors } from '@vinejs/vine'
import { endTokens, hashToken, issueToken, ownerOfToken } from '#services/auth/email_token_service'
import { verifyEmail } from '#services/auth/email_verification_service'
import {
  requestPasswordReset,
  resetLinksSettled,
  resetPasswordWithLink,
} from '#services/auth/password_reset_service'
import { createPerson, removePeople } from '#tests/helpers/households'
import { forgetMails, resetMails } from '#tests/helpers/mail'

const IP = '203.0.113.41'
const passwords = { password: 'kettle-Moss-4417', passwordConfirmation: 'kettle-Moss-4417' }

async function linkFor(person: User, purpose: 'reset_password' | 'verify_email') {
  const { token } = await issueToken(person, purpose, 1)
  return hashToken(token)
}

const startAfresh = async () => {
  forgetMails()
  await limiter.clear(['memory'])
}

test.group('Password reset', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => startAfresh())
  group.each.teardown(() => resetLinksSettled())

  test('makes the link only once the request has been answered', async ({ assert }) => {
    const person = await createPerson()
    let answer!: () => void
    const answered = new Promise<void>((resolve) => (answer = resolve))

    await requestPasswordReset(person.email, IP, answered)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.lengthOf(await EmailToken.all(), 0)

    answer()
    assert.lengthOf(await resetMails(person.email), 1)
  })

  test('sends it also when the browser went away without the answer', async ({ assert }) => {
    const person = await createPerson()

    await requestPasswordReset(person.email, IP, Promise.reject(new Error('Premature close')))

    assert.lengthOf(await resetMails(person.email), 1)
  })

  test('takes no hash of a token that is for something else', async ({ assert }) => {
    const person = await createPerson()
    const reset = await linkFor(person, 'reset_password')
    const verify = await linkFor(person, 'verify_email')

    assert.isNull(await resetPasswordWithLink(verify, passwords, IP))
    assert.isFalse(await verifyEmail(person, reset))
    assert.isNull(await resetPasswordWithLink('', passwords, IP))
    const done = await resetPasswordWithLink(reset, passwords, IP)
    assert.equal(done?.id, person.id)
    assert.isNull(await resetPasswordWithLink(reset, passwords, IP))
  })

  test('keeps the link when the password will not do', async ({ assert }) => {
    const person = await createPerson()
    const reset = await linkFor(person, 'reset_password')

    await assert.rejects(
      () => resetPasswordWithLink(reset, { password: 'short', passwordConfirmation: 'short' }, IP),
      errors.E_VALIDATION_ERROR
    )

    assert.equal(await ownerOfToken(reset, 'reset_password'), person.id)
  })

  test('ends tokens of one purpose, or all, of one person', async ({ assert }) => {
    const [person, other] = [await createPerson(), await createPerson()]
    for (const one of [person, other]) {
      await linkFor(one, 'reset_password')
      await linkFor(one, 'verify_email')
    }
    const left = async () => {
      const rows = await EmailToken.query().orderBy('userId').orderBy('purpose')
      return rows.map(({ userId, purpose }) => `${userId} ${purpose}`)
    }
    const theirs = [`${other.id} reset_password`, `${other.id} verify_email`]

    await db.transaction((client) => endTokens(person, client, 'reset_password'))
    assert.deepEqual(await left(), [`${person.id} verify_email`, ...theirs])
    await db.transaction((client) => endTokens(person, client))
    assert.deepEqual(await left(), theirs)
  })
})

test.group('Password reset, committed', (group) => {
  group.each.setup(() => startAfresh())

  test('used twice at once works once', async ({ assert, cleanup }) => {
    const person = await createPerson({ household: null })
    cleanup(() => removePeople(person.id))
    const reset = await linkFor(person, 'reset_password')
    const choices = ['first-choice-81', 'second-choice-82', 'third-choice-83']

    const results = await Promise.all(
      choices.map((password) =>
        resetPasswordWithLink(reset, { password, passwordConfirmation: password }, IP)
      )
    )

    assert.lengthOf(results.filter(Boolean), 1)
    const { password } = await User.findOrFail(person.id)
    const winner = results.findIndex(Boolean)
    assert.isTrue(await hash.verify(password, choices[winner]))
  })
})
