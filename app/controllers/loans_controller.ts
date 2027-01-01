import LoanTransformer from '#transformers/loan_transformer'
import TransactionTransformer from '#transformers/transaction_transformer'
import UserTransformer from '#transformers/user_transformer'
import { canSpendFromAny, changeableEntries } from '#services/access/account_access_service'
import { today } from '#utils/dates'
import { membersOf } from '#services/members/household_member_service'
import { sharingOf } from '#services/loans/loan_sharing_service'
import { formatWithSign } from '#shared/money'
import { archivedWarning } from '#services/ledger/entry_query_service'
import {
  changeLoan,
  changeRepayment,
  recordLoan,
  recordRepayment,
  removeLoan,
  removeRepayment,
  shareLoan,
} from '#services/workflows/loan_workflow_service'
import {
  findLoan,
  listLoans,
  loanActions,
  loanTotals,
  repaymentRoom,
} from '#services/loans/loan_query_service'
import { loanSharingValidator, loanValidator, repaymentValidator } from '#validators/loan'
import { validateRemovals } from '#validators/transaction'
import { errors as lucidErrors } from '@adonisjs/lucid'
import { memberOf } from '#middleware/household_middleware'
import type { Member } from '#services/members/member'
import type { HttpContext, HttpRequest } from '@adonisjs/core/http'
import AttachmentException from '#exceptions/attachment_exception'
import { toastRefusal } from '#utils/refusals'
import { toastWarning } from '#utils/toasts'

/** A loan that the member can see with its entries, or a 404 */
async function findLoanOrFail(member: Member, id: number) {
  const found = await findLoan(member, Number(id))
  if (!found) throw new lucidErrors.E_ROW_NOT_FOUND()

  return found
}

/** A repayment of the loan in the URL, which they see if they see the loan, or a 404 */
async function findRepaymentOrFail(member: Member, params: HttpContext['params']) {
  const { entries } = await findLoanOrFail(member, params.id)
  const entry = entries.find(({ id }) => id === Number(params.entryId))
  if (entry?.loanPart !== 'repayment') throw new lucidErrors.E_ROW_NOT_FOUND()

  return entry
}

async function readLoan(request: HttpRequest) {
  const { dueOn, note, accountId, predatesApp, ...input } =
    await request.validateUsing(loanValidator)

  return {
    ...input,
    dueOn: dueOn || null,
    note: note ?? null,
    accountId: accountId ?? null,
    predatesApp: predatesApp ?? false,
  }
}

async function readRepayment(request: HttpRequest) {
  const { note, ...input } = await request.validateUsing(repaymentValidator)

  return { ...input, note: note ?? null }
}

/**
 * A loan from before the app has no entry to hold files, so they are refused
 * rather than dropped
 */
async function refuseFiles({ request, uploads }: HttpContext) {
  const removals = await validateRemovals(request)
  if (uploads?.length || removals.length) {
    throw new AttachmentException('Files cannot be attached to a loan from before the app')
  }
}

export default class LoansController {
  async index(ctx: HttpContext) {
    const { inertia } = ctx
    const member = memberOf(ctx)
    const loans = await listLoans(member)

    return inertia.render('loans/index', {
      loans: LoanTransformer.transform(loans, member),
      totals: await loanTotals(member),
      today: today(),
    })
  }

  async show(ctx: HttpContext) {
    const { params, inertia } = ctx
    const member = memberOf(ctx)
    const found = await findLoanOrFail(member, params.id)
    const { entries } = found
    const changeable = changeableEntries(entries)
    const sharing = sharingOf(found)
    const members = sharing && (await membersOf(member))
    // Whoever added it has every right on it, and nobody can change that
    const others = members && members.filter(({ id }) => id !== found.loan.createdBy)

    return inertia.render('loans/show', {
      loan: LoanTransformer.transform(found, member),
      entries: TransactionTransformer.transform(entries, changeable),
      may: loanActions(found, changeable),
      /** There is something left to repay, and they have an account to put it on */
      canRepay: !found.settled && (await canSpendFromAny(member)),
      /** Null for whoever cannot manage it, who is not told that there is any. So is "members". */
      sharing,
      /** Those it can be shared with, among them whoever asks if somebody else added it */
      members: others && UserTransformer.transform(others),
      /** By entry id, the most that each repayment can be changed to */
      rooms: Object.fromEntries(
        entries
          .filter((entry) => entry.loanPart === 'repayment')
          .map((entry) => [entry.id, repaymentRoom(found, entry)])
      ),
      today: today(),
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const member = memberOf(ctx)
    const input = await readLoan(request)
    if (input.predatesApp) await refuseFiles(ctx)

    const id = await recordLoan(input, ctx.uploads ?? [], member)

    session.flash('success', `Added loan of ${formatWithSign(input.amount)}`)
    response.redirect().toRoute('loans.show', { id })
  }

  async update(ctx: HttpContext) {
    const { params, request, session } = ctx
    const member = memberOf(ctx)
    const before = await findLoanOrFail(member, params.id)
    const { id, predatesApp } = before.loan
    const input = await readLoan(request)
    if (predatesApp) await refuseFiles(ctx)
    const files = { add: ctx.uploads ?? [], removeIds: await validateRemovals(request) }

    const opening = await changeLoan(before.loan, input, files, member)

    const replaced = before.entries.find((entry) => entry.loanPart === 'opening')
    toastWarning(ctx, await archivedWarning(member, [replaced, opening]))
    session.flash('success', 'Saved the loan')
    await this.#toLoan(ctx, id)
  }

  async updateSharing(ctx: HttpContext) {
    const { params, request, session } = ctx
    const member = memberOf(ctx)
    const { loan } = await findLoanOrFail(member, params.id)
    const input = await request.validateUsing(loanSharingValidator)

    await shareLoan(loan.id, input, member)

    session.flash('success', 'Saved who can see the loan')
    // They may have taken it away from themselves
    await this.#toLoan(ctx, loan.id)
  }

  /** A button without a form, so a refusal is shown as a toast */
  async destroy(ctx: HttpContext) {
    const { params, response, session } = ctx
    const member = memberOf(ctx)
    const { loan } = await findLoanOrFail(member, params.id)

    const deleted = await toastRefusal(ctx, async () => {
      const opening = await removeLoan(loan.id, member)
      session.flash('success', `Deleted the loan of ${formatWithSign(loan.amount)}`)
      toastWarning(ctx, await archivedWarning(member, [opening]))
    })
    if (!deleted) return this.#toLoan(ctx, loan.id)

    response.redirect().toRoute('loans.index')
  }

  async storeRepayment(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    const { loan } = await findLoanOrFail(member, params.id)
    const input = await readRepayment(request)

    await recordRepayment(loan.id, input, ctx.uploads ?? [], member)

    session.flash('success', `Added repayment of ${formatWithSign(input.amount)}`)
    response.redirect().toRoute('loans.show', { id: loan.id })
  }

  async updateRepayment(ctx: HttpContext) {
    const { params, request, session } = ctx
    const member = memberOf(ctx)
    const before = await findRepaymentOrFail(member, params)
    const input = await readRepayment(request)
    const changes = { add: ctx.uploads ?? [], removeIds: await validateRemovals(request) }

    const entry = await changeRepayment(before.id, input, changes, member)

    session.flash('success', `Saved repayment of ${formatWithSign(input.amount)}`)
    toastWarning(ctx, await archivedWarning(member, [before, entry]))
    await this.#toLoan(ctx, before.loanId!)
  }

  /** A button without a form, so a refusal is shown as a toast */
  async destroyRepayment(ctx: HttpContext) {
    const { params, session } = ctx
    const member = memberOf(ctx)
    const { id, loanId } = await findRepaymentOrFail(member, params)

    await toastRefusal(ctx, async () => {
      const entry = await removeRepayment(id, member)
      session.flash('success', `Deleted repayment of ${formatWithSign(entry.amount)}`)
      toastWarning(ctx, await archivedWarning(member, [entry]))
    })

    await this.#toLoan(ctx, loanId!)
  }

  /**
   * Back to the loan, or to the list if it is not theirs to see any more: they may have
   * seen it only through the account that it was just taken off, or have given up their share
   */
  async #toLoan(ctx: HttpContext, id: number) {
    const redirect = ctx.response.redirect()
    if (await findLoan(memberOf(ctx), id)) return redirect.toRoute('loans.show', { id })
    redirect.toRoute('loans.index')
  }
}
