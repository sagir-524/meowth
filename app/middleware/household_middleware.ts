import type User from '#models/user'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { findMember, safeId, type Member } from '#services/households'
import { hasLeft } from '#services/household_members'
import { StaleHouseholdException } from '#exceptions/stale_household_exception'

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
 */
export async function openMember(ctx: HttpContext, user: User): Promise<Member | null> {
  if (ctx.member) return ctx.member

  const staysOnPage =
    ctx.request.header('x-inertia-partial-component') !== undefined ||
    ctx.session.flashMessages.has('inputErrorsBag')

  return findMember(user, staysOnPage ? pageHousehold(ctx) : undefined)
}

/**
 * For routes with household data. Sends people without a household to the page
 * that creates one, and refuses changes from a page of another household.
 */
export default class HouseholdMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const user = ctx.auth.getUserOrFail()
    const isRead = ['GET', 'HEAD'].includes(ctx.request.method())
    const member = isRead ? await openMember(ctx, user) : await findMember(user)

    if (!member) {
      ctx.session.reflash()
      // Or their button would seem to have done nothing
      if (!isRead && (await isOfLeft(ctx, user))) ctx.session.flash('error', NO_LONGER_THERE)
      return ctx.response.redirect().toRoute('households.create')
    }
    if (!isRead) await refuseStale(ctx, user, member)

    ctx.member = member
    return next()
  }
}

/** No "reload": the page that comes back with it already shows where they are now */
const NO_LONGER_THERE = 'You are no longer in that household, so nothing was saved.'

/**
 * The browser sends the header with everything, so a change without it does not
 * come from a page that knows its household, and is refused too.
 */
async function refuseStale(ctx: HttpContext, user: User, { householdId }: Member) {
  const from = pageHousehold(ctx)
  if (from === householdId) return

  if (!from) {
    throw new StaleHouseholdException(
      'This page is out of date, so nothing was saved. Reload the page and try again.'
    )
  }
  throw new StaleHouseholdException(
    (await isOfLeft(ctx, user))
      ? NO_LONGER_THERE
      : 'Another household was opened since this page was loaded, so nothing was saved. Reload the page to continue.'
  )
}

/** Whether the page is of a household that they have left, or were removed from */
async function isOfLeft(ctx: HttpContext, { id }: User) {
  return hasLeft(safeId(pageHousehold(ctx) ?? 0), id)
}

/** Nothing for a header that is missing or not an id */
function pageHousehold({ request }: HttpContext) {
  return Number(request.header(PAGE_HOUSEHOLD)) || undefined
}
