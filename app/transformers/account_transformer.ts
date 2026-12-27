import type { AccountOverview } from '#services/accounts'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class AccountTransformer extends BaseTransformer<
  AccountOverview['accounts'][number]
> {
  toObject() {
    const { account, balance, card, hasEntries } = this.resource

    return {
      id: account.id,
      name: account.name,
      type: account.type,
      userId: account.userId,
      owner: account.user.displayName,
      openingBalance: account.openingBalance,
      creditLimit: account.creditLimit,
      statementDay: account.statementDay,
      dueDay: account.dueDay,
      archived: account.archivedAt !== null,
      balance,
      card,
      hasEntries,
    }
  }
}
