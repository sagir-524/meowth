import type { AccountOverview } from '#services/accounts/account_service'
import { BaseTransformer } from '@adonisjs/core/transformers'

/**
 * An account as the member may see it. Without "See balance", every figure is null,
 * and so are a card's days, unless they may change them. Nothing else is left out:
 * members see whose accounts there are.
 */
export default class AccountTransformer extends BaseTransformer<
  AccountOverview['accounts'][number]
> {
  toObject() {
    const { account, access, given, balance, card, hasEntries } = this.resource
    const seesDays = access.view || access.manage

    return {
      id: account.id,
      name: account.name,
      type: account.type,
      userId: account.userId,
      owner: account.user.displayName,
      openingBalance: access.view ? account.openingBalance : null,
      creditLimit: access.view ? account.creditLimit : null,
      statementDay: seesDays ? account.statementDay : null,
      dueDay: seesDays ? account.dueDay : null,
      archived: account.archivedAt !== null,
      /** Null means that it is private */
      balance,
      card,
      hasEntries,
      /** What the member may do with it in the open household */
      access: { view: access.view, spend: access.spend, manage: access.manage },
      /** Who was given what on it. Null unless it is their own. */
      given,
    }
  }
}
