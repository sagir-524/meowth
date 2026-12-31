import AccountTransformer from '#transformers/account_transformer'
import UserTransformer from '#transformers/user_transformer'
import { countCash, LedgerError, type CashCount } from '#services/ledger'
import { AccessError, accessTo, setAccessOfAll } from '#services/account_access'
import { membersOf } from '#services/household_members'
import { formatWithSign } from '#utils/money'
import {
  AccountError,
  accountOverview,
  archiveAccount,
  createAccount,
  deleteAccount,
  findAccountOrFail,
  restoreAccount,
  updateAccount,
} from '#services/accounts'
import {
  accountAccessValidator,
  accountTypeValidator,
  countCashValidator,
  validateAccount,
} from '#validators/account'
import { errors as vineErrors } from '@vinejs/vine'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

function fieldError(field: string, message: string) {
  return new vineErrors.E_VALIDATION_ERROR([{ field, message, rule: 'account' }])
}

/** For forms: shows a business rule error next to its field */
async function asFieldError<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (error instanceof AccountError || error instanceof AccessError)
      throw fieldError(error.field, error.message)
    // The only input of a count is the amount
    if (error instanceof LedgerError) throw fieldError('countedAmount', error.message)
    throw error
  }
}

function countMessage({ difference }: CashCount) {
  if (difference === 0) return 'The balance already matches. Nothing was recorded'

  const what = difference < 0 ? 'spending' : 'income'
  return `Recorded ${formatWithSign(Math.abs(difference))} as ${what} under Unrecorded cash`
}

export default class AccountsController {
  async index(ctx: HttpContext) {
    const { inertia } = ctx
    const member = memberOf(ctx)
    const { accounts, totals, hiddenAccounts } = await accountOverview(member)
    const people = await membersOf(member)

    return inertia.render('accounts/index', {
      accounts: AccountTransformer.transform(accounts),
      people: UserTransformer.transform(people),
      totals,
      hiddenAccounts,
    })
  }

  async store({ request, response, session, auth }: HttpContext) {
    const { type } = await request.validateUsing(accountTypeValidator)
    const input = await validateAccount(request, type, { seesBalance: true })

    const account = await asFieldError(() => createAccount(type, input, auth.getUserOrFail()))

    session.flash('success', `Added "${account.name}"`)
    response.redirect().toRoute('accounts.index')
  }

  async update(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    const { id, type, openingBalance } = await findAccountOrFail(member, params.id)
    const access = await accessTo(member, [id])
    // The service decides again once the account is locked
    const seesBalance = access.get(id)?.view ?? false
    const input = await validateAccount(request, type, {
      seesBalance,
      opening: openingBalance,
    })

    const account = await asFieldError(() => updateAccount(id, input, member))

    session.flash('success', `Saved "${account.name}"`)
    response.redirect().toRoute('accounts.index')
  }

  async updateAccess(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    const { id, name } = await findAccountOrFail(member, params.id)
    const { people } = await request.validateUsing(accountAccessValidator)

    await asFieldError(() => setAccessOfAll(id, people, member))

    session.flash('success', `Saved who can use "${name}"`)
    response.redirect().toRoute('accounts.index')
  }

  async archive(ctx: HttpContext) {
    await this.#act(ctx, archiveAccount, 'Archived')
  }

  async restore(ctx: HttpContext) {
    await this.#act(ctx, restoreAccount, 'Restored')
  }

  async destroy(ctx: HttpContext) {
    await this.#act(ctx, deleteAccount, 'Deleted')
  }

  async count(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    const { id } = await findAccountOrFail(member, params.id)
    const { countedAmount } = await request.validateUsing(countCashValidator)

    const result = await asFieldError(() => countCash({ accountId: id, countedAmount }, member))

    session.flash('success', countMessage(result))
    response.redirect().toRoute('accounts.index')
  }

  /** A button without a form, so a refusal is shown as a toast */
  async #act(ctx: HttpContext, action: typeof archiveAccount, done: string) {
    const { params, response, session } = ctx

    try {
      const account = await action(params.id, memberOf(ctx))
      session.flash('success', `${done} "${account.name}"`)
    } catch (error) {
      if (!(error instanceof AccountError)) throw error
      session.flash('error', error.message)
    }

    response.redirect().toRoute('accounts.index')
  }
}
