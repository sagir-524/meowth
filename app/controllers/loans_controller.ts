import LoanTransformer from '#transformers/loan_transformer'
import TransactionTransformer from '#transformers/transaction_transformer'
import { changeableEntries } from '#services/account_access'
import { AttachmentError, removeFiles, saveWithAttachments } from '#services/attachments'
import { today } from '#services/dates'
import { formatTaka } from '#services/money'
import { archivedBalanceWarnings } from '#services/transactions'
import {
  addRepayment,
  createLoan,
  deleteLoan,
  deleteRepayment,
  findLoan,
  listLoans,
  loanActions,
  LoanError,
  loanTotals,
  repaymentRoom,
  updateLoan,
  updateRepayment,
} from '#services/loans'
import { loanValidator, repaymentValidator } from '#validators/loan'
import { validateRemovals } from '#validators/transaction'
import { errors as lucidErrors } from '@adonisjs/lucid'
import { errors as vineErrors } from '@vinejs/vine'
import { memberOf } from '#middleware/household_middleware'
import type { Member } from '#services/households'
import type Transaction from '#models/transaction'
import type { HttpContext, HttpRequest } from '@adonisjs/core/http'

function fieldError(field: string, message: string) {
  return new vineErrors.E_VALIDATION_ERROR([{ field, message, rule: 'loan' }])
}

/** For forms: shows a business rule error next to its field */
async function asFieldError<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (!(error instanceof LoanError || error instanceof AttachmentError)) throw error
    throw fieldError(error.field, error.message)
  }
}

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

const accountsOf = (entry: Transaction | null | undefined) =>
  entry ? [entry.fromAccountId, entry.toAccountId] : []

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
    throw fieldError('attachments', 'Files cannot be attached to a loan from before the app')
  }
}

export default class LoansController {
  async index(ctx: HttpContext) {
    const { inertia } = ctx
    const member = memberOf(ctx)
    const loans = await listLoans(member)

    return inertia.render('loans/index', {
      loans: LoanTransformer.transform(loans),
      totals: await loanTotals(member),
      today: today(),
    })
  }

  async show(ctx: HttpContext) {
    const { params, inertia } = ctx
    const member = memberOf(ctx)
    const found = await findLoanOrFail(member, params.id)
    const { entries } = found
    const changeable = await changeableEntries(member, entries)

    return inertia.render('loans/show', {
      loan: LoanTransformer.transform(found),
      entries: TransactionTransformer.transform(entries, changeable),
      may: loanActions(found, changeable),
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
    let id: number

    if (input.predatesApp) {
      await refuseFiles(ctx)
      const { loan } = await asFieldError(() => createLoan(input, member))
      id = loan.id
    } else {
      const opening = await asFieldError(() =>
        saveWithAttachments(
          async (client) => {
            const saved = await createLoan(input, member, { client })
            return saved.opening!
          },
          { add: ctx.uploads ?? [], removeIds: [] },
          member
        )
      )
      id = opening.loanId!
    }

    session.flash('success', `Added loan of ৳${formatTaka(input.amount)}`)
    response.redirect().toRoute('loans.show', { id })
  }

  async update(ctx: HttpContext) {
    const { params, request, session } = ctx
    const member = memberOf(ctx)
    const before = await findLoanOrFail(member, params.id)
    const { id, predatesApp } = before.loan
    const input = await readLoan(request)

    if (predatesApp) {
      await refuseFiles(ctx)
      await asFieldError(() => updateLoan(id, input, member))
    } else {
      const changes = { add: ctx.uploads ?? [], removeIds: await validateRemovals(request) }
      const opening = await asFieldError(() =>
        saveWithAttachments(
          async (client) => {
            const saved = await updateLoan(id, input, member, { client })
            return saved.opening!
          },
          changes,
          member
        )
      )
      const replaced = before.entries.find((entry) => entry.loanPart === 'opening')
      await this.#warn(ctx, [...accountsOf(replaced), ...accountsOf(opening)])
    }

    session.flash('success', 'Saved the loan')
    await this.#toLoan(ctx, id)
  }

  /** A button without a form, so a refusal is shown as a toast */
  async destroy(ctx: HttpContext) {
    const { params, response, session } = ctx
    const member = memberOf(ctx)
    const { loan } = await findLoanOrFail(member, params.id)

    try {
      const { opening, storagePaths } = await deleteLoan(loan.id, member)
      await removeFiles(storagePaths)
      session.flash('success', `Deleted the loan of ৳${formatTaka(loan.amount)}`)
      await this.#warn(ctx, accountsOf(opening))
    } catch (error) {
      if (!(error instanceof LoanError)) throw error
      session.flash('error', error.message)
      return this.#toLoan(ctx, loan.id)
    }

    response.redirect().toRoute('loans.index')
  }

  async storeRepayment(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    const { loan } = await findLoanOrFail(member, params.id)
    const input = await readRepayment(request)

    await asFieldError(() =>
      saveWithAttachments(
        (client) => addRepayment(loan.id, input, member, { client }),
        { add: ctx.uploads ?? [], removeIds: [] },
        member
      )
    )

    session.flash('success', `Added repayment of ৳${formatTaka(input.amount)}`)
    response.redirect().toRoute('loans.show', { id: loan.id })
  }

  async updateRepayment(ctx: HttpContext) {
    const { params, request, session } = ctx
    const member = memberOf(ctx)
    const before = await findRepaymentOrFail(member, params)
    const replaced = accountsOf(before)
    const input = await readRepayment(request)
    const changes = { add: ctx.uploads ?? [], removeIds: await validateRemovals(request) }

    const entry = await asFieldError(() =>
      saveWithAttachments(
        (client) => updateRepayment(before.id, input, member, { client }),
        changes,
        member
      )
    )

    session.flash('success', `Saved repayment of ৳${formatTaka(input.amount)}`)
    await this.#warn(ctx, [...replaced, ...accountsOf(entry)])
    await this.#toLoan(ctx, before.loanId!)
  }

  /** A button without a form, so a refusal is shown as a toast */
  async destroyRepayment(ctx: HttpContext) {
    const { params, session } = ctx
    const member = memberOf(ctx)
    const { id, loanId } = await findRepaymentOrFail(member, params)

    try {
      const entry = await deleteRepayment(id, member)
      await removeFiles(entry.attachments.map((file) => file.storagePath))
      session.flash('success', `Deleted repayment of ৳${formatTaka(entry.amount)}`)
      await this.#warn(ctx, accountsOf(entry))
    } catch (error) {
      if (!(error instanceof LoanError)) throw error
      session.flash('error', error.message)
    }

    await this.#toLoan(ctx, loanId!)
  }

  /**
   * Back to the loan, or to the list if it is not theirs to see any more: they may have
   * seen it only through the account that it was just taken off
   */
  async #toLoan(ctx: HttpContext, id: number) {
    const redirect = ctx.response.redirect()
    if (await findLoan(memberOf(ctx), id)) return redirect.toRoute('loans.show', { id })
    redirect.toRoute('loans.index')
  }

  async #warn(ctx: HttpContext, accountIds: (number | null)[]) {
    const warnings = await archivedBalanceWarnings(memberOf(ctx), accountIds)
    if (warnings.length) ctx.session.flash('warning', warnings.join('. '))
  }
}
