import User from '#models/user'
import { confirming } from '#services/auth/confirmed_address_service'
import { clientNetwork, countTowards } from '#services/auth/rate_limit_service'
import { addUser, type NewUser } from '#services/auth/user_account_service'
import { provesAddress } from '#services/households/invitation_service'

/** Within an hour, those refused because the email is taken included */
export const REGISTRATIONS_PER_IP = 10

/**
 * Adds someone who registered in the app, with an address that is still to be
 * verified. It is counted first, because the error for a taken address tells who
 * has an account. Throws "E_TOO_MANY_REQUESTS" at the limit.
 *
 * The hash of an open invitation's link proves the address it was sent to, so
 * that one is verified at once. Any other address is not.
 */
export async function registerUser(data: NewUser, ip: string, invitationLink: string | null) {
  await countTowards([
    {
      key: `register:${clientNetwork(ip)}`,
      requests: REGISTRATIONS_PER_IP,
      duration: '1 hour',
    },
  ])

  return addUser(data, async (fields) => {
    const isProved = await provesAddress(invitationLink, fields.email)

    return confirming(async (client, confirm) => {
      const user = await User.create({ ...fields, emailVerifiedAt: null }, { client })
      if (isProved) await confirm(user)
      return user
    })
  })
}
