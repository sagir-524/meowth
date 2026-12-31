import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A data migration: everyone added before "user:create" made cash accounts gets
 * one. It names them as app/services/accounts/account_service.ts does, but does not import it,
 * because a migration must keep working when the app changes.
 */
export default class extends BaseSchema {
  async up() {
    this.defer(async (db) => {
      const users = await db
        .from('users')
        .select('id', 'full_name', 'email')
        .whereRaw(
          `not exists (select 1 from accounts
            where user_id = users.id and type = 'cash' and archived_at is null)`
        )
        .orderBy('id')

      for (const user of users) {
        const first = user.full_name?.trim().split(/\s+/)[0] || user.email.split('@')[0]
        const base = `${first.slice(0, 80)}'s cash`

        let name = base
        for (let number = 2; ; number++) {
          const taken = await db
            .from('accounts')
            .whereNull('archived_at')
            .whereRaw('lower(name) = lower(?)', [name])
            .first()
          if (!taken) break
          name = `${base} ${number}`
        }

        const now = new Date()
        await db
          .table('accounts')
          .insert({ name, type: 'cash', user_id: user.id, created_at: now, updated_at: now })
      }
    })
  }

  /**
   * Removes only cash accounts of people that hold nothing: no entries, no
   * opening balance, not archived. Anything used stays.
   */
  async down() {
    this.defer(async (db) => {
      await db.rawQuery(
        `delete from accounts
          where type = 'cash' and user_id is not null
            and opening_balance = 0 and archived_at is null
            and not exists (select 1 from transactions
              where from_account_id = accounts.id or to_account_id = accounts.id)`
      )
    })
  }
}
