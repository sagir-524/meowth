import type Account from '#models/account'
import type Transaction from '#models/transaction'
import { BaseTransformer } from '@adonisjs/core/transformers'

const account = (item: Account | null) =>
  item && { id: item.id, name: item.name, type: item.type, archived: item.archivedAt !== null }

/** Needs both accounts, the category with its parent, and the creator loaded */
export default class TransactionTransformer extends BaseTransformer<Transaction> {
  toObject() {
    const { id, type, amount, date, note, fromAccount, toAccount, category, creator } =
      this.resource

    return {
      id,
      type,
      amount,
      date,
      note,
      fromAccount: account(fromAccount ?? null),
      toAccount: account(toAccount ?? null),
      category: category
        ? {
            id: category.id,
            name: category.name,
            kind: category.kind,
            parentId: category.parentId,
            parentName: category.parent?.name ?? null,
            archived: category.archivedAt !== null,
          }
        : null,
      createdBy: creator.fullName || creator.email,
    }
  }
}
