import type Invitation from '#models/invitation'
import { DateTime } from 'luxon'

/** Apart from the invitations service, for what that service itself uses */

export type InvitationStatus = 'open' | 'expired' | NonNullable<Invitation['outcome']>

export const statusOf = ({ outcome, expiresAt }: Invitation): InvitationStatus =>
  outcome ?? (expiresAt > DateTime.now() ? 'open' : 'expired')
