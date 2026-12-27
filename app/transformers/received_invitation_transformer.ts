import type Invitation from '#models/invitation'
import { BaseTransformer } from '@adonisjs/core/transformers'

/**
 * An open invitation as the invited person sees it. Needs the household and the
 * inviter loaded. The address is there because anyone can type any name.
 */
export default class ReceivedInvitationTransformer extends BaseTransformer<Invitation> {
  toObject() {
    const { id, email, expiresAt, household, inviter } = this.resource

    return {
      id,
      email,
      household: household.name,
      inviter: inviter.displayName,
      inviterEmail: inviter.email,
      expiresAt: expiresAt.toISO()!,
    }
  }
}
