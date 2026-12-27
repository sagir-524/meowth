import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Every loan entry belongs to a loan: as the money first lent or borrowed
 * ("opening", at most one) or as a repayment
 */
export default class extends BaseSchema {
  protected tableName = 'transactions'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table
        .integer('loan_id')
        .nullable()
        .references('id')
        .inTable('loans')
        .onDelete('RESTRICT')
        .index()
      table.string('loan_part', 20).nullable()

      table.check("(loan_id is not null) = (type = 'loan')", [], 'transactions_loan_id_check')
      table.check(
        "(loan_part is not null) = (type = 'loan') and loan_part in ('opening', 'repayment')",
        [],
        'transactions_loan_part_check'
      )
    })

    this.schema.raw(
      "create unique index transactions_loan_opening_unique on transactions (loan_id) where loan_part = 'opening'"
    )
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropChecks(['transactions_loan_id_check', 'transactions_loan_part_check'])
      // Their indexes and the foreign key go with the columns
      table.dropColumns('loan_id', 'loan_part')
    })
  }
}
