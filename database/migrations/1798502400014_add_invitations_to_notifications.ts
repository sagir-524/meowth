import { BaseSchema } from '@adonisjs/lucid/schema'

const LIMIT_COLUMNS = [
  'category_name',
  'expense_category_name',
  'total',
  'limit_amount',
  'month',
  'created_by',
]
const REMINDER_COLUMNS = ['name', 'due_on', 'made_on']
const INVITATION_COLUMNS = ['invitation_id', 'household_name', 'person_name', 'person_email']

type Kind = {
  /** What it always has */
  has: string[]
  /** Links that are cleared when what they lead to is deleted */
  mayHave?: string[]
}

const OLD_KINDS: Record<string, Kind> = {
  limit: {
    has: ['household_id', 'amount', ...LIMIT_COLUMNS],
    mayHave: ['limit_check_id', 'transaction_id', 'category_id'],
  },
  cost_due: {
    has: ['household_id', 'amount', ...REMINDER_COLUMNS],
    mayHave: ['scheduled_item_id'],
  },
  card_due: { has: ['amount', ...REMINDER_COLUMNS], mayHave: ['account_id'] },
}

/**
 * Whoever is invited does not belong to the household yet, so that kind has no
 * "household_id", by which it could be opened or named.
 */
const NEW_KINDS: Record<string, Kind> = {
  invited: { has: INVITATION_COLUMNS },
  invite_accepted: { has: ['household_id', ...INVITATION_COLUMNS] },
  invite_declined: { has: ['household_id', ...INVITATION_COLUMNS] },
}

/** Each kind has its own columns, and none of those that only others have */
function shape(kinds: Record<string, Kind>) {
  const columnsOf = ({ has, mayHave = [] }: Kind) => [...has, ...mayHave]
  const all = new Set(Object.values(kinds).flatMap(columnsOf))
  const cases = Object.entries(kinds).map(([name, kind]) => {
    const others = [...all].filter((column) => !columnsOf(kind).includes(column))
    return `when '${name}' then
      num_nulls(${kind.has.join(', ')}) = 0 and num_nonnulls(${others.join(', ')}) = 0`
  })

  return `alter table notifications add constraint notifications_shape_check check (
    case kind ${cases.join(' ')} else false end
  )`
}

/** Someone is invited to a household, or has answered whoever invited them */
export default class extends BaseSchema {
  protected tableName = 'notifications'

  async up() {
    this.schema.raw('alter table notifications drop constraint notifications_shape_check')
    this.schema.alterTable(this.tableName, (table) => {
      table.setNullable('amount')
      // It only goes with its household, or when whoever invited leaves that
      table
        .integer('invitation_id')
        .nullable()
        .references('id')
        .inTable('invitations')
        .onDelete('CASCADE')
      // Copies, as in the other kinds
      table.string('household_name', 100).nullable()
      // The other person: who invited, or who answered
      table.string('person_name', 255).nullable()
      table.string('person_email', 254).nullable()
    })
    this.schema.raw(shape({ ...OLD_KINDS, ...NEW_KINDS }))
    // An invitation tells the invited person once, and gets one answer
    this.schema.raw(
      `create unique index notifications_invitation_unique
        on notifications (invitation_id, (kind = 'invited')) where invitation_id is not null`
    )
    // For the worker, which looks every minute for open ones that nobody was told of
    this.schema.raw(
      'create index invitations_open_index on invitations (expires_at) where outcome is null'
    )
  }

  /** The new kinds do not fit the old table, so they are removed */
  async down() {
    this.schema.raw('drop index invitations_open_index')
    this.schema.raw(
      "delete from notifications where kind in ('invited', 'invite_accepted', 'invite_declined')"
    )
    this.schema.raw('alter table notifications drop constraint notifications_shape_check')
    // The unique index goes with its column
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumns('invitation_id', 'household_name', 'person_name', 'person_email')
      table.dropNullable('amount')
    })
    this.schema.raw(shape(OLD_KINDS))
  }
}
