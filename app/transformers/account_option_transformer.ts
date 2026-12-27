import type Account from '#models/account'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** An account by name, without its balance. Needs its user loaded. */
export default class AccountOptionTransformer extends BaseTransformer<Account> {
  toObject() {
    const { id, name, type, userId, user, archivedAt } = this.resource

    return { id, name, type, userId, owner: user.displayName, archived: archivedAt !== null }
  }
}
