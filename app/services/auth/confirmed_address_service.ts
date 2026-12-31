import type User from '#models/user'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { notifyConfirmed } from '#services/households/invitation_alert_service'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * A transaction that may confirm someone's address, with the function to do so. It
 * is the only way for people to get "email_verified_at" in the app, because what
 * waited for that has to follow the commit: telling them who invited them.
 */
export async function confirming<T>(
  run: (client: TransactionClientContract, confirm: (person: User) => Promise<void>) => Promise<T>
): Promise<T> {
  let confirmed: User | null = null

  const result = await db.transaction(async (client) =>
    run(client, async (person) => {
      if (person.emailVerifiedAt) return

      await person.merge({ emailVerifiedAt: DateTime.now() }).save()
      confirmed = person
    })
  )
  // Waited for, so that the next page has the right number on the bell
  if (confirmed) await notifyConfirmed(confirmed)

  return result
}
