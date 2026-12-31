import AccountOptionTransformer from '#transformers/account_option_transformer'
import CategoryOptionTransformer from '#transformers/category_option_transformer'
import TransactionTransformer from '#transformers/transaction_transformer'
import UserTransformer from '#transformers/user_transformer'
import { createEntry, deleteEntry, LedgerError, updateEntry } from '#services/ledger'
import { changeableEntries, lostRepayments } from '#services/account_access'
import { deleteLostRepayment } from '#services/loans'
import { AttachmentError, removeFiles, saveWithAttachments } from '#services/attachments'
import { currentMonth } from '#utils/dates'
import { costPaidBy } from '#services/scheduled_payments'
import { formatWithSign } from '#utils/money'
import {
  archivedBalanceWarnings,
  filterOptions,
  findEntryOrFail,
  formerChosen,
  listEntries,
} from '#services/transactions'
import { readFilters, validateEntry, validateRemovals } from '#validators/transaction'
import { errors as vineErrors } from '@vinejs/vine'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

/** For forms: shows a business rule error next to its field */
async function asFieldError<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (!(error instanceof LedgerError || error instanceof AttachmentError)) throw error
    throw new vineErrors.E_VALIDATION_ERROR([
      { field: error.field, message: error.message, rule: 'ledger' },
    ])
  }
}

export default class TransactionsController {
  async index(ctx: HttpContext) {
    const { request, inertia } = ctx
    const member = memberOf(ctx)
    const filters = readFilters(request.qs())
    const { entries, otherEntries, pagination, totals, hasAnyEntry } = await listEntries(
      member,
      filters
    )
    const options = await filterOptions(member)
    const changeable = await changeableEntries(member, entries)

    return inertia.render('transactions/index', {
      entries: TransactionTransformer.transform(
        entries,
        changeable,
        await lostRepayments(member, entries, changeable)
      ),
      otherEntries,
      filters: { ...filters, page: pagination.page },
      pagination,
      totals,
      hasAnyEntry,
      currentMonth: currentMonth(),
      accounts: AccountOptionTransformer.transform(options.accounts),
      categories: CategoryOptionTransformer.transform(options.categories),
      people: UserTransformer.transform(options.people),
      formerChosen: await formerChosen(member, filters),
    })
  }

  async store(ctx: HttpContext) {
    const { request, session } = ctx
    const member = memberOf(ctx)
    const input = await validateEntry(request)

    await asFieldError(() =>
      saveWithAttachments(
        (client) => createEntry(input, member, { client }),
        { add: ctx.uploads ?? [], removeIds: [] },
        member
      )
    )

    session.flash('success', `Added ${input.type} of ${formatWithSign(input.amount)}`)
    this.#back(ctx)
  }

  async update(ctx: HttpContext) {
    const { params, request, session } = ctx
    const member = memberOf(ctx)
    const before = await findEntryOrFail(member, params.id)
    const accounts = [before.fromAccountId, before.toAccountId]
    const input = await validateEntry(request)

    const changes = { add: ctx.uploads ?? [], removeIds: await validateRemovals(request) }

    const entry = await asFieldError(() =>
      saveWithAttachments(
        (client) => updateEntry(before.id, input, member, { client }),
        changes,
        member
      )
    )

    session.flash('success', `Saved ${input.type} of ${formatWithSign(input.amount)}`)
    await this.#warn(ctx, [...accounts, entry.fromAccountId, entry.toAccountId])
    this.#back(ctx)
  }

  async destroy(ctx: HttpContext) {
    const { params, session } = ctx
    const member = memberOf(ctx)
    const { id, loanPart } = await findEntryOrFail(member, params.id)

    // Asked first, as deleting the entry removes the link
    const cost = await costPaidBy(member, id)

    try {
      const entry =
        loanPart === 'repayment'
          ? await deleteLostRepayment(id, member)
          : await deleteEntry(id, member)
      await removeFiles(entry.attachments.map((attachment) => attachment.storagePath))
      const due = cost === null ? '' : `. "${cost}" is due again`
      const what = loanPart ?? entry.type
      session.flash('success', `Deleted ${what} of ${formatWithSign(entry.amount)}${due}`)
      await this.#warn(ctx, [entry.fromAccountId, entry.toAccountId])
    } catch (error) {
      // A button without a form, so a refusal is shown as a toast
      if (!(error instanceof LedgerError)) throw error
      session.flash('error', error.message)
    }

    this.#back(ctx)
  }

  async #warn(ctx: HttpContext, accountIds: (number | null)[]) {
    const warnings = await archivedBalanceWarnings(memberOf(ctx), accountIds)
    if (warnings.length) ctx.session.flash('warning', warnings.join('. '))
  }

  /** To the page the form was opened on, with its filters */
  #back({ response }: HttpContext) {
    response.redirect().withQs().back('/transactions')
  }
}
