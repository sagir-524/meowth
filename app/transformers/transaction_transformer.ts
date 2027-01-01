import type Account from '#models/account'
import type Transaction from '#models/transaction'
import { isPrivate, PRIVATE_ACCOUNT } from '#services/access/account_access_service'
import { isFormer } from '#services/members/household_member_service'
import { BaseTransformer } from '@adonisjs/core/transformers'

/**
 * An account of someone who has left the household is known by its owner only. Its
 * name, and whether it is archived, may have changed since, which is not the
 * household's business. Of a private one, nothing is told but whose it is.
 */
const account = (item: Account | null) => {
  if (!item) return null
  const former = isFormer(item.user)
  const hidden = former || isPrivate(item)

  return {
    id: item.id,
    name: former ? 'Account' : hidden ? PRIVATE_ACCOUNT : item.name,
    type: hidden ? null : item.type,
    userId: item.userId,
    owner: item.user.displayName,
    archived: !hidden && item.archivedAt !== null,
    /** Whether its owner has left the household */
    former,
  }
}

/**
 * Needs both accounts with their users, the category with its parent, the creator, the person it
 * was for, the loan and the attachments loaded, the people "withFormer", as
 * "entriesWithDetails" does. "changeable" is from "changeableEntries",
 * and "lost" from "lostRepayments".
 */
export default class TransactionTransformer extends BaseTransformer<Transaction> {
  constructor(
    entry: Transaction,
    protected changeable: Set<number>,
    protected lost = new Set<number>()
  ) {
    super(entry)
  }

  toObject() {
    const { id, type, amount, date, note, fromAccount, toAccount, category, creator, loan } =
      this.resource
    const { personalFor } = this.resource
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
      /** Whether the member can change and delete it */
      canChange: this.changeable.has(id),
      /** Whether it is a repayment that can only be deleted, as nobody can open its loan */
      canOnlyDelete: this.lost.has(id),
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
      /** Whether that person has left the household */
      createdByFormer: isFormer(creator),
      /** Who the expense was for, or null for a household cost */
      personalFor: personalFor
        ? { id: personalFor.id, name: personalFor.displayName, former: isFormer(personalFor) }
        : null,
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
