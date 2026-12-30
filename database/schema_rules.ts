import { type SchemaRules } from '@adonisjs/lucid/types/schema_generator'

/**
 * A text column limited to a few values by a database check
 */
const oneOf = (...values: string[]) => ({
  tsType: values.map((value) => `'${value}'`).join(' | '),
  decorators: [{ name: '@column' }],
})

export default {
  types: {
    // app/services/pg_types.ts reads bigint as a safe integer and date as
    // "YYYY-MM-DD"
    bigint: { tsType: 'number', decorators: [{ name: '@column' }] },
    date: { tsType: 'string', imports: [], decorators: [{ name: '@column' }] },
  },
  tables: {
    accounts: {
      columns: { type: oneOf('bank', 'wallet', 'cash', 'card') },
    },
    categories: {
      columns: {
        kind: oneOf('income', 'expense'),
        system_key: oneOf('bank_charges', 'unrecorded_cash_expense', 'unrecorded_cash_income'),
      },
    },
    category_limits: {
      columns: { kind: oneOf('expense') },
    },
    budgets: {
      columns: { kind: oneOf('expense') },
    },
    transactions: {
      columns: {
        type: oneOf('income', 'expense', 'transfer', 'loan'),
        loan_part: oneOf('opening', 'repayment'),
      },
    },
    loans: {
      columns: { direction: oneOf('lent', 'borrowed') },
    },
    scheduled_items: {
      columns: {
        kind: oneOf('expense'),
        frequency: oneOf('once', 'weekly', 'monthly', 'yearly'),
      },
    },
    email_tokens: {
      columns: { purpose: oneOf('verify_email', 'reset_password') },
    },
    invitations: {
      columns: { outcome: oneOf('accepted', 'declined', 'cancelled') },
    },
    notifications: {
      columns: {
        kind: oneOf(
          'limit',
          'cost_due',
          'card_due',
          'invited',
          'invite_accepted',
          'invite_declined',
          'loan_shared',
          'loan_repaid'
        ),
      },
    },
  },
} satisfies SchemaRules
