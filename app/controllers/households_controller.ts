import Household from '#models/household'
import { memberOf } from '#middleware/household_middleware'
import { storageShare } from '#services/attachments'
import { membersOf } from '#services/household_members'
import { createHousehold, HouseholdError, switchHousehold } from '#services/households'
import { invitationsFor, invitationsOf } from '#services/invitations'
import { beforeDeleting, deleteHousehold } from '#services/deleting_household'
import { beforeLeaving } from '#services/leaving'
import InvitationTransformer from '#transformers/invitation_transformer'
import ReceivedInvitationTransformer from '#transformers/received_invitation_transformer'
import UserTransformer from '#transformers/user_transformer'
import { deleteHouseholdValidator, householdValidator } from '#validators/household'
import { errors as vineErrors } from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'

/** For forms: shows a business rule error next to its field */
async function asFieldError<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (!(error instanceof HouseholdError)) throw error
    throw new vineErrors.E_VALIDATION_ERROR([
      { field: error.field, message: error.message, rule: 'household' },
    ])
  }
}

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
    const { ownerId } = await Household.findOrFail(member.householdId)
    const invitations = await invitationsOf(member)
    const share = await storageShare(member)

    return inertia.render('households/show', {
      members: UserTransformer.transform(await membersOf(member)),
      ownerId,
      // About the person who looks, never about another member. The owner cannot leave
      leaving: ownerId === member.id ? null : await beforeLeaving(member),
      // Only for an owner who is alone in it. Null for everyone else, who cannot delete it
      deleting: await beforeDeleting(member),
      invitations: invitations && InvitationTransformer.transform(invitations),
      // Their own, to other households
      received: ReceivedInvitationTransformer.transform(await invitationsFor(auth.getUserOrFail())),
      // Left out for others, so that nothing tells them there is such a figure
      ...(share === null ? {} : { storageShare: share }),
    })
  }

  async store({ auth, request, response, session }: HttpContext) {
    const input = await request.validateUsing(householdValidator)
    const household = await asFieldError(() => createHousehold(input, auth.getUserOrFail()))

    session.flash('success', `Created "${household.name}"`)
    response.redirect().toRoute('dashboard')
  }

  /** Another household of theirs is open after it, or none */
  async destroy(ctx: HttpContext) {
    const { inertia, request, response, session } = ctx
    const { name } = await request.validateUsing(deleteHouseholdValidator)

    const household = await asFieldError(() => deleteHousehold(name, memberOf(ctx)))

    session.flash(
      'success',
      household ? `Deleted "${household.name}"` : 'This household is already deleted'
    )
    // The pages before this one are of a household that no longer exists
    inertia.clearHistory()
    response.redirect().toRoute('dashboard')
  }

  /** Always to the dashboard: the page they were on can be about the other household */
  async open({ auth, params, response, session }: HttpContext) {
    try {
      const household = await switchHousehold(Number(params.id), auth.getUserOrFail())
      session.flash('success', `Opened "${household.name}"`)
    } catch (error) {
      if (!(error instanceof HouseholdError)) throw error
      session.flash('error', error.message)
    }

    response.redirect().toRoute('dashboard')
  }
}
