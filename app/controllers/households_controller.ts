import Household from '#models/household'
import { memberOf } from '#middleware/household_middleware'
import { storageShare } from '#services/attachments/attachment_service'
import { membersOf } from '#services/members/household_member_service'
import { createHousehold, switchHousehold } from '#services/households/household_service'
import { invitationsFor, invitationsOf } from '#services/households/invitation_service'
import { beforeDeleting, deleteHousehold } from '#services/households/household_deletion_service'
import { beforeLeaving } from '#services/households/leaving_service'
import InvitationTransformer from '#transformers/invitation_transformer'
import ReceivedInvitationTransformer from '#transformers/received_invitation_transformer'
import UserTransformer from '#transformers/user_transformer'
import { deleteHouseholdValidator, householdValidator } from '#validators/household'
import type { HttpContext } from '@adonisjs/core/http'
import { toastRefusal } from '#utils/refusals'

/** For anyone signed in: these work without a household, but for "show" and "destroy" */
export default class HouseholdsController {
  /** Creating one, or joining one that they are invited to */
  async create({ auth, inertia }: HttpContext) {
    return inertia.render('households/create', {
      invitations: ReceivedInvitationTransformer.transform(
        await invitationsFor(auth.getUserOrFail())
      ),
    })
  }

  /** Who belongs to the open household. Only its owner sees who is invited and the storage used. */
  async show(ctx: HttpContext) {
    const { auth, inertia } = ctx
    const member = memberOf(ctx)
    const household = await Household.findOrFail(member.householdId)
    const { ownerId } = household
    const members = await membersOf(member)
    const invitations = await invitationsOf(member, household)
    const share = await storageShare(member, household)

    return inertia.render('households/show', {
      members: UserTransformer.transform(members),
      ownerId,
      // About the person who looks, never about another member. The owner cannot leave
      leaving: ownerId === member.id ? null : await beforeLeaving(member),
      // Only for an owner who is alone in it. Null for everyone else, who cannot delete it
      deleting: await beforeDeleting(member, { household, members }),
      invitations: invitations && InvitationTransformer.transform(invitations),
      // Their own, to other households
      received: ReceivedInvitationTransformer.transform(await invitationsFor(auth.getUserOrFail())),
      // Left out for others, so that nothing tells them there is such a figure
      ...(share === null ? {} : { storageShare: share }),
    })
  }

  async store({ auth, request, response, session }: HttpContext) {
    const input = await request.validateUsing(householdValidator)
    const household = await createHousehold(input, auth.getUserOrFail())

    session.flash('success', `Created "${household.name}"`)
    response.redirect().toRoute('dashboard')
  }

  /** Another household of theirs is open after it, or none */
  async destroy(ctx: HttpContext) {
    const { inertia, request, response, session } = ctx
    const { name } = await request.validateUsing(deleteHouseholdValidator)

    const household = await deleteHousehold(name, memberOf(ctx))

    session.flash(
      'success',
      household ? `Deleted "${household.name}"` : 'This household is already deleted'
    )
    // The pages before this one are of a household that no longer exists
    inertia.clearHistory()
    response.redirect().toRoute('dashboard')
  }

  /** Always to the dashboard: the page they were on can be about the other household */
  async open(ctx: HttpContext) {
    const { auth, params, response, session } = ctx

    await toastRefusal(ctx, async () => {
      const household = await switchHousehold(Number(params.id), auth.getUserOrFail())
      session.flash('success', `Opened "${household.name}"`)
    })

    response.redirect().toRoute('dashboard')
  }
}
