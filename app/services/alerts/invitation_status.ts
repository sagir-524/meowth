import type Invitation from '#models/invitation'
import { DateTime } from 'luxon'

/** Apart from the invitations service, as the alerts need it and must not import that */

export type InvitationStatus = 'open' | 'expired' | NonNullable<Invitation['outcome']>

export const statusOf = ({ outcome, expiresAt }: Invitation): InvitationStatus =>
  outcome ?? (expiresAt > DateTime.now() ? 'open' : 'expired')
