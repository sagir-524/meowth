import type Account from '#models/account'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** An account by name, without its balance */
export default class AccountOptionTransformer extends BaseTransformer<Account> {
  toObject() {
    const { id, name, type, archivedAt } = this.resource

    return { id, name, type, archived: archivedAt !== null }
  }
}
