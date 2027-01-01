import type ScheduledItem from '#models/scheduled_item'
import { isPrivate, PRIVATE_ACCOUNT } from '#services/access/account_access_service'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** Needs the account "withKnown" and with its user, the category with its parent, and the person loaded */
export default class ScheduledItemTransformer extends BaseTransformer<ScheduledItem> {
  toObject() {
    const { id, name, amount, frequency, nextDueOn, note, category, account } = this.resource
    const { personalFor } = this.resource

    return {
      id,
      name,
      amount,
      frequency,
      nextDueOn,
      note,
      /** Who it is for, or null for a household cost */
      personalFor: personalFor ? { id: personalFor.id, name: personalFor.displayName } : null,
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
            name: isPrivate(account) ? PRIVATE_ACCOUNT : account.name,
            userId: account.userId,
            owner: account.user.displayName,
            archived: !isPrivate(account) && account.archivedAt !== null,
          }
        : null,
    }
  }
}
