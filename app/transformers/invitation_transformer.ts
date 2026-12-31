import type Invitation from '#models/invitation'
import { statusOf } from '#services/households/invitation_service'
import { BaseTransformer } from '@adonisjs/core/transformers'

/**
 * An invitation as the owner of the household sees it. It must not tell whether
 * the address has an account.
 */
export default class InvitationTransformer extends BaseTransformer<Invitation> {
  toObject() {
    const { id, email, expiresAt } = this.resource

    return { id, email, status: statusOf(this.resource), expiresAt: expiresAt.toISO()! }
  }
}
