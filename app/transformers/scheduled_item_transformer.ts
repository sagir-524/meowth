import type ScheduledItem from '#models/scheduled_item'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** Needs the account with its user, and the category with its parent loaded */
export default class ScheduledItemTransformer extends BaseTransformer<ScheduledItem> {
  toObject() {
    const { id, name, amount, frequency, nextDueOn, note, category, account } = this.resource

    return {
      id,
      name,
      amount,
      frequency,
      nextDueOn,
      note,
      category: {
        id: category.id,
        name: category.name,
        parentId: category.parentId,
        parentName: category.parent?.name ?? null,
        archived: category.archivedAt !== null,
      },
      account: account
        ? {
            id: account.id,
            name: account.name,
            userId: account.userId,
            owner: account.user.displayName,
            archived: account.archivedAt !== null,
          }
        : null,
    }
  }
}
