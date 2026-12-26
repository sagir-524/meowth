import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'attachments'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table
        .integer('transaction_id')
        .notNullable()
        .references('id')
        .inTable('transactions')
        .onDelete('CASCADE')
      table.string('original_name').notNullable()
      table.string('mime_type').notNullable()
      // Bytes
      table.integer('size').notNullable()
      table.string('storage_path').notNullable().unique()
      table
        .integer('uploaded_by')
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()

      table.check('size >= 0', [], 'attachments_size_check')
      table.index(['transaction_id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
