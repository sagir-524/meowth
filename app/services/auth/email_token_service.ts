import User from '#models/user'
import EmailToken from '#models/email_token'
import { DateTime } from 'luxon'
import { createHash, randomBytes } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * The secrets in links that are sent by email. Only their hash is stored, so
 * the database does not let anyone make a link. After the link was opened,
 * everything here goes by that hash, and the token itself is no longer needed.
 *
 * A person has one token for each purpose. Asking again replaces it, which is
 * what makes older links stop working.
 */

export type EmailTokenPurpose = EmailToken['purpose']

/**
 * How long a link works, in hours. A confirmation can take its time: mail can be
 * late or read the next day, and the link is no use to anyone who cannot sign in.
 */
export const VERIFY_EMAIL_HOURS = 24
/** Short, as whoever has such a link can take the account over */
export const RESET_PASSWORD_HOURS = 1

/** 256 random bits */
const TOKEN_BYTES = 32

/** A new one. It goes into a mail, and nowhere else. */
export const makeToken = () => randomBytes(TOKEN_BYTES).toString('base64url')

/** What is stored of a token. It is random, so it needs no slow hash. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** Makes a token for the person's current address, and ends their older one */
export async function issueToken(
  { id: userId }: Pick<User, 'id'>,
  purpose: EmailTokenPurpose,
  hours: number
): Promise<{ token: string; email: string }> {
  const token = makeToken()
  const now = DateTime.now()

  const email = await db.transaction(async (client) => {
    // So that two requests at once do not both add the first one
    const person = await lockPerson(userId, client)
    await EmailToken.updateOrCreate(
      { userId, purpose },
      {
        email: person.email,
        hash: hashToken(token),
        expiresAt: now.plus({ hours }),
        usedAt: null,
        createdAt: now,
      },
      { client }
    )
    return person.email
  })

  return { token, email }
}

/** Whose token this is, if it still works. It is not used up by asking. */
export async function ownerOfToken(
  hash: string,
  purpose: EmailTokenPurpose
): Promise<number | null> {
  const row = await EmailToken.query().where({ hash, purpose }).first()
  if (!row || !isLive(row)) return null

  const person = await User.find(row.userId)
  return person?.email === row.email ? row.userId : null
}

/**
 * Uses the token of this person up, and gives them, locked. Null if it does not
 * work, or not any more. Of two requests at once, one gets null.
 */
export async function useToken(
  { id: userId }: Pick<User, 'id'>,
  hash: string,
  purpose: EmailTokenPurpose,
  client: TransactionClientContract
): Promise<User | null> {
  const person = await lockPerson(userId, client)
  const row = await EmailToken.query({ client }).where({ userId, hash, purpose }).first()
  if (!row || !isLive(row) || row.email !== person.email) return null

  await row.merge({ usedAt: DateTime.now() }).save()
  return person
}

/**
 * Makes links of this person stop working: those of one purpose, or all. The
 * caller's transaction has to hold the lock on the person.
 */
export async function endTokens(
  { id: userId }: Pick<User, 'id'>,
  client: TransactionClientContract,
  purpose?: EmailTokenPurpose
): Promise<void> {
  await EmailToken.query({ client })
    .where({ userId })
    .if(purpose, (query) => query.where('purpose', purpose!))
    .delete()
}

const isLive = ({ usedAt, expiresAt }: EmailToken) => !usedAt && expiresAt > DateTime.now()

/**
 * Everything that changes a person's tokens takes this lock first. Whoever has deleted
 * their login meanwhile is not found, which is a 404 for a request that was running.
 */
export function lockPerson(id: number, client: TransactionClientContract) {
  return User.query({ client }).where('id', id).whereNull('deletedAt').forUpdate().firstOrFail()
}
