import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'

/**
 * A former member keeps their row in "household_members", so a foreign key to it lets
 * new rows name them. Each such key needs a trigger that refuses that, as those of the
 * migration "refuse_former_members". This reads the keys from the database, so that a
 * new column cannot be forgotten.
 */

/**
 * Columns that name a person without the key to "household_members", with what keeps a
 * former member out of them, or why that is not needed.
 */
const PEOPLE: Record<string, string> = {
  'accounts.user_id': 'An account belongs to a person and no household',
  'email_tokens.user_id': 'A link in a mail belongs to a person',
  'push_subscriptions.user_id': 'A device belongs to a person',
  'remember_me_tokens.tokenable_id': 'A sign-in belongs to a person',
  'savings_targets.user_id': 'A target belongs to a person',
  'household_members.user_id': 'This is the membership itself',
  'notifications.created_by':
    'A copy of who entered the expense, which can have been before they left',
  'notification_recipients.user_id':
    'Whoever has left by now is passed over when they are read ("currentCopies")',
  // These have a trigger, which the tests below try
  'attachments.uploaded_by': 'attachments_uploaded_by_not_former',
  'households.owner_id': 'households_owner_id_not_former',
}

type Key = { table: string; columns: string[]; target: string }

async function foreignKeys(): Promise<Key[]> {
  const { rows } = await db.rawQuery(
    `select keys.conrelid::regclass::text as "table", keys.confrelid::regclass::text as target,
        array(
          select attname::text from unnest(keys.conkey) with ordinality as parts (number, place)
          join pg_attribute on attrelid = keys.conrelid and attnum = number order by place
        ) as columns
      from pg_constraint as keys
      where keys.contype = 'f' and keys.connamespace = 'public'::regnamespace
      order by 1, 3`
  )
  return rows
}

type Trigger = { table: string; name: string; columns: string[]; args: string[]; insert: boolean }

/** Row triggers before an insert or update that are switched on */
async function triggers(): Promise<Trigger[]> {
  const { rows } = await db.rawQuery(
    `select tgrelid::regclass::text as "table", tgname as name, (tgtype & 4) > 0 as insert,
        array(
          select attname::text from pg_attribute
          where attrelid = tgrelid and attnum = any(tgattr)
        ) as columns,
        string_to_array(encode(tgargs, 'escape'), '\\000') as args
      from pg_trigger join pg_proc on pg_proc.oid = tgfoid
      where not tgisinternal and tgenabled = 'O' and tgqual is null
        and (tgtype & 1) > 0 and (tgtype & 2) > 0 and (tgtype & 16) > 0
        and proname in ('check_member_is_current', 'check_uploader_is_current')`
  )
  return rows
}

test.group('Columns that name a member', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('all refuse someone who has left', async ({ assert }) => {
    const keys = await foreignKeys()
    const all = await triggers()
    const toMembers = keys.filter(({ target }) => target === 'household_members')
    assert.isAtLeast(toMembers.length, 12)

    const unprotected = toMembers.filter(({ table, columns: [household, person] }) => {
      const trigger = all.find((one) => one.table === table && one.args[1] === person)
      return !(
        trigger?.insert &&
        trigger.args[0] === household &&
        // It has to run whenever one of the columns it looks at is written
        [household, person].every((column) => trigger.columns.includes(column))
      )
    })
    assert.deepEqual(
      unprotected.map(({ table, columns }) => `${table} (${columns.join(', ')})`),
      [],
      'Add a trigger with "check_member_is_current" for it, in the migration that adds the column'
    )
  })

  test('are known, also where they only refer to a person', async ({ assert }) => {
    const keys = await foreignKeys()
    const protectedToo = new Set(
      keys
        .filter(({ target }) => target === 'household_members')
        .map(({ table, columns }) => `${table}.${columns[1]}`)
    )
    const toUsers = keys
      .filter(({ target }) => target === 'users')
      .map(({ table, columns }) => `${table}.${columns[0]}`)
      .filter((column) => !protectedToo.has(column))

    assert.sameMembers(
      toUsers,
      Object.keys(PEOPLE),
      'Say in PEOPLE what keeps a former member out of a new column, or give it the foreign key and the trigger'
    )
    const all = await triggers()
    const names = all.map(({ name }) => name)
    for (const name of ['attachments_uploaded_by_not_former', 'households_owner_id_not_former']) {
      assert.include(names, name)
    }
  })
})
