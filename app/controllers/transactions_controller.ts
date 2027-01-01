import AccountOptionTransformer from '#transformers/account_option_transformer'
import CategoryOptionTransformer from '#transformers/category_option_transformer'
import TransactionTransformer from '#transformers/transaction_transformer'
import UserTransformer from '#transformers/user_transformer'
import { createEntry, updateEntry } from '#services/ledger/ledger_service'
import { changeableEntries } from '#services/access/account_access_service'
import { lostRepayments } from '#services/access/departure_service'
import { removeEntry } from '#services/workflows/entry_workflow_service'
import { saveWithAttachments } from '#services/attachments/attachment_service'
import { aroundPeriod, monthOf, monthRange, today } from '#utils/dates'
import { formatWithSign } from '#shared/money'
import { filterOptions, formerChosen } from '#services/ledger/entry_options_service'
import { archivedWarning, findEntryOrFail, listEntries } from '#services/ledger/entry_query_service'
import { readFilters, validateEntry, validateRemovals } from '#validators/transaction'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'
import { toastRefusal } from '#utils/refusals'
import { toastWarning } from '#utils/toasts'

export default class TransactionsController {
  async index(ctx: HttpContext) {
    const { request, inertia } = ctx
    const member = memberOf(ctx)
    const filters = readFilters(request.qs())
    // First, as the list takes names from it
    const options = await filterOptions(member)
    const { entries, otherEntries, pagination, totals, hasAnyEntry } = await listEntries(
      member,
      filters,
      options
    )
    const date = today()
    const thisMonth = monthOf(date)
    // All time has no dates, so a date range starts from this month
    const period = filters.period ?? monthRange(filters.month ?? thisMonth)
    const changeable = changeableEntries(entries)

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
      currentMonth: thisMonth,
      today: date,
      dates: { period, ...aroundPeriod(period, date) },
      accounts: AccountOptionTransformer.transform(options.accounts),
      categories: CategoryOptionTransformer.transform(options.categories),
      people: UserTransformer.transform(options.people),
      formerChosen: await formerChosen(member, filters, options.people),
    })
  }

  async store(ctx: HttpContext) {
    const { request, session } = ctx
    const member = memberOf(ctx)
    const input = await validateEntry(request)

    await saveWithAttachments(
      (client) => createEntry(input, member, { client }),
      { add: ctx.uploads ?? [], removeIds: [] },
      member
    )

    session.flash('success', `Added ${input.type} of ${formatWithSign(input.amount)}`)
    this.#back(ctx)
  }

  async update(ctx: HttpContext) {
    const { params, request, session } = ctx
    const member = memberOf(ctx)
    const before = await findEntryOrFail(member, params.id)
    const input = await validateEntry(request)

    const changes = { add: ctx.uploads ?? [], removeIds: await validateRemovals(request) }

    const entry = await saveWithAttachments(
      (client) => updateEntry(before.id, input, member, { client }),
      changes,
      member
    )

    session.flash('success', `Saved ${input.type} of ${formatWithSign(input.amount)}`)
    toastWarning(ctx, await archivedWarning(member, [before, entry]))
    this.#back(ctx)
  }

  async destroy(ctx: HttpContext) {
    const { params, session } = ctx
    const member = memberOf(ctx)
    const found = await findEntryOrFail(member, params.id)

    // A button without a form
    await toastRefusal(ctx, async () => {
      const { entry, dueAgain } = await removeEntry(found, member)
      const due = dueAgain === null ? '' : `. "${dueAgain}" is due again`
      const what = found.loanPart ?? entry.type
      session.flash('success', `Deleted ${what} of ${formatWithSign(entry.amount)}${due}`)
      toastWarning(ctx, await archivedWarning(member, [entry]))
    })

    this.#back(ctx)
  }

  /** To the page the form was opened on, with its filters */
  #back({ response }: HttpContext) {
    response.redirect().withQs().back('/transactions')
  }
}
