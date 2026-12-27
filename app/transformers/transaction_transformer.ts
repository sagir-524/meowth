import type Account from '#models/account'
import type Transaction from '#models/transaction'
import { BaseTransformer } from '@adonisjs/core/transformers'

const account = (item: Account | null) =>
  item && {
    id: item.id,
    name: item.name,
    type: item.type,
    userId: item.userId,
    owner: item.user.displayName,
    archived: item.archivedAt !== null,
  }

/**
 * Needs both accounts with their users, the category with its parent, the creator, the loan and
 * the attachments loaded
 */
export default class TransactionTransformer extends BaseTransformer<Transaction> {
  toObject() {
    const { id, type, amount, date, note, fromAccount, toAccount, category, creator, loan } =
      this.resource
    const attachments = this.resource.attachments.map((file) => ({
      id: file.id,
      name: file.originalName,
      type: file.mimeType,
      size: file.size,
    }))

    return {
      id,
      type,
      amount,
      date,
      note,
      attachments,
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
      createdBy: creator.displayName,
      // Null on a loan entry too, when its loan is not theirs to see
      loan: loan
        ? {
            id: loan.id,
            person: loan.person,
            direction: loan.direction,
            part: this.resource.loanPart!,
          }
        : null,
    }
  }
}
