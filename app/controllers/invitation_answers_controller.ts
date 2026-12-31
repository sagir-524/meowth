import type User from '#models/user'
import type { HttpContext } from '@adonisjs/core/http'
import { invitationLink, keepInvitationLink } from '#services/households/invitation_link_service'
import {
  answerInvitation,
  invitationOfLink,
  statusOf,
  type InvitationAnswer,
} from '#services/households/invitation_service'
import { returnAfterSignIn } from '#services/auth/sign_in_service'
import ReceivedInvitationTransformer from '#transformers/received_invitation_transformer'
import { toastRefusal } from '#utils/refusals'

type Found = NonNullable<Awaited<ReturnType<typeof invitationOfLink>>>

/**
 * What the invited person does. The link in the mail only leaves its token's hash
 * in the session, like the one that confirms an address, and goes on to a page
 * with buttons. These work without the link as well, for a confirmed address.
 */
export default class InvitationAnswersController {
  /** The address in the mail. Mail scanners open it too, so it changes nothing. */
  async link(ctx: HttpContext) {
    const { request, response } = ctx
    keepInvitationLink(ctx, request.qs().token)

    response.header('Referrer-Policy', 'no-referrer')
    response.header('Cache-Control', 'no-store')
    // Redirects carry the query on unless told not to
    return response.redirect().withQs(false).toRoute('invitation_answers.show')
  }

  /** The invitation of the link, signed in or not */
  async show(ctx: HttpContext) {
    const { auth, inertia, response } = ctx
    response.header('Cache-Control', 'no-store')

    const invitation = await invitationOfLink(invitationLink(ctx))
    const state = stateFor(invitation, auth.user)
    // They sign in, register or log out, and come back
    if (state === 'guest' || state === 'someone_else') {
      returnAfterSignIn(ctx, 'invitation_answers.show')
    }

    return inertia.render('invitations/show', {
      state,
      invitation:
        invitation && (state === 'guest' || state === 'ready')
          ? ReceivedInvitationTransformer.transform(invitation)
          : null,
      // Only to say who should sign in
      invitedEmail: state === 'someone_else' ? invitation!.email : null,
    })
  }

  async accept(ctx: HttpContext) {
    await this.#answer(ctx, 'accepted')
  }

  async decline(ctx: HttpContext) {
    await this.#answer(ctx, 'declined')
  }

  /** By the id, so that it is about the invitation on the page, not the latest link */
  async #answer(ctx: HttpContext, answer: InvitationAnswer) {
    const { auth, inertia, params, response, session } = ctx

    const answered = await toastRefusal(ctx, async () => {
      const { household, repeated } = await answerInvitation(
        Number(params.id),
        answer,
        auth.getUserOrFail(),
        invitationLink(ctx)
      )
      const done = answer === 'accepted' ? 'joined' : 'declined to join'
      session.flash('success', `You ${repeated ? 'already ' : ''}${done} "${household.name}"`)
      // Another household is open now, whose pages are not those before it
      if (answer === 'accepted' && !repeated) inertia.clearHistory()
    })
    if (!answered) return response.redirect().withQs(false).back()

    response.redirect().withQs(false).toRoute('dashboard')
  }
}

/** What the page of a link says. Only "guest" and "ready" show what is in the invitation. */
function stateFor(invitation: Found | null, user: User | undefined) {
  if (!invitation) return 'unknown'

  const status = statusOf(invitation)
  if (status === 'expired' || status === 'cancelled') return status

  const isTheirs = user?.email === invitation.email
  if (status === 'open') return !user ? 'guest' : isTheirs ? 'ready' : 'someone_else'

  // How it was answered is only for whoever did
  return isTheirs ? status : 'answered'
}
