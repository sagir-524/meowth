import type User from '#models/user'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { findMember } from '#services/households/household_service'
import type { Member } from '#services/members/member'
import StaleHouseholdException from '#exceptions/stale_household_exception'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    /** Set by this middleware. Read it with "memberOf". */
    member?: Member
  }
}

/** The household that a page was opened in, sent by "inertia/lib/household.ts" */
const PAGE_HOUSEHOLD = 'x-household-id'

/** The signed-in person as a member of the open household */
export function memberOf({ member }: HttpContext): Member {
  if (!member) throw new Error('This route needs the "household" middleware')

  return member
}

/**
 * The household to show a page of: the open one, with two exceptions for a page
 * that was opened before another household was. A partial reload replaces only
 * some of its data, and one with errors still has its form. Both stay in the
 * page's own household, or a second try could save there what was meant for
 * this one. (A browser sends the header again when it follows a redirect.)
 * "ofPage" is for a route that only gives a part of a page, which stays there too.
 */
export async function openMember(
  ctx: HttpContext,
  user: User,
  { ofPage = false } = {}
): Promise<Member | null> {
  if (ctx.member) return ctx.member

  const staysOnPage =
    ofPage ||
    ctx.request.header('x-inertia-partial-component') !== undefined ||
    ctx.session.flashMessages.has('inputErrorsBag')

  return findMember(user, staysOnPage ? pageHousehold(ctx) : undefined)
}

/**
 * For routes with household data. Sends people without a household to the page
 * that creates one, and refuses changes from a page of another household.
 */
export default class HouseholdMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { ofPage?: boolean } = {}) {
    const user = ctx.auth.getUserOrFail()
    const isRead = ['GET', 'HEAD'].includes(ctx.request.method())
    const member = isRead ? await openMember(ctx, user, options) : await findMember(user)

    if (!member) {
      ctx.session.reflash()
      // Their last household is gone while a tab of it was open. Without words, what
      // they pressed there would seem to have done nothing
      if (!isRead && pageHousehold(ctx)) {
        ctx.session.flash('error', 'You are not in a household any more, so nothing was saved.')
      }
      return ctx.response.redirect().toRoute('households.create')
    }
    if (!isRead) refuseStale(pageHousehold(ctx), member)

    ctx.member = member
    return next()
  }
}

/**
 * The browser sends the header with everything, so a change without it does not
 * come from a page that knows its household, and is refused too.
 */
function refuseStale(from: number | undefined, { householdId }: Member) {
  if (from === householdId) return

  throw new StaleHouseholdException(
    from
      ? // Also for someone who has left that household. The words must not tell the two
        // apart, as a household one has left is answered like one that does not exist
        'Another household was opened since this page was loaded, or you are no longer in the one it shows, so nothing was saved. Reload the page to continue.'
      : 'This page is out of date, so nothing was saved. Reload the page and try again.'
  )
}

/** Nothing for a header that is missing or not an id */
function pageHousehold({ request }: HttpContext) {
  return Number(request.header(PAGE_HOUSEHOLD)) || undefined
}
