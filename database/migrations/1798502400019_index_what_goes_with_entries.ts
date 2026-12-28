import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Deleting a household deletes all its entries and categories, and for each of them
 * PostgreSQL looks for the rows that go or change with it. Without an index that reads
 * the whole table every time, while the accounts are locked.
 */
const INDEXES = [
  ['limit_checks', 'transaction_id'],
  ['notifications', 'transaction_id'],
  ['notifications', 'category_id'],
] as const

export default class extends BaseSchema {
  async up() {
    for (const [name, column] of INDEXES) {
      this.schema.alterTable(name, (table) => table.index(column))
    }
  }

  async down() {
    for (const [name, column] of INDEXES) {
      this.schema.alterTable(name, (table) => table.dropIndex(column))
    }
  }
}
