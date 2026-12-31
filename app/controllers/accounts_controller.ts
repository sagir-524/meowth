import AccountTransformer from '#transformers/account_transformer'
import UserTransformer from '#transformers/user_transformer'
import { countCash, type CashCount } from '#services/ledger/ledger_service'
import { accessTo } from '#services/access/account_access_service'
import { setAccessOfAll } from '#services/access/account_sharing_service'
import { membersOf } from '#services/households/household_member_service'
import { formatWithSign } from '#utils/money'
import {
  accountOverview,
  archiveAccount,
  createAccount,
  deleteAccount,
  findAccountOrFail,
  restoreAccount,
  updateAccount,
} from '#services/accounts/account_service'
import {
  accountAccessValidator,
  accountTypeValidator,
  countCashValidator,
  validateAccount,
} from '#validators/account'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'
import { toastRefusal } from '#utils/refusals'
import LedgerException from '#exceptions/ledger_exception'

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

    const account = await createAccount(type, input, auth.getUserOrFail())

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

    const account = await updateAccount(id, input, member)

    session.flash('success', `Saved "${account.name}"`)
    response.redirect().toRoute('accounts.index')
  }

  async updateAccess(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    const { id, name } = await findAccountOrFail(member, params.id)
    const { people } = await request.validateUsing(accountAccessValidator)

    await setAccessOfAll(id, people, member)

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

    const result = await countCash({ accountId: id, countedAmount }, member).catch((error) => {
      if (!(error instanceof LedgerException)) throw error
      // The only input of the form is the amount
      throw new LedgerException('countedAmount', error.message)
    })

    session.flash('success', countMessage(result))
    response.redirect().toRoute('accounts.index')
  }

  /** A button without a form, so a refusal is shown as a toast */
  async #act(ctx: HttpContext, action: typeof archiveAccount, done: string) {
    const { params, response, session } = ctx

    await toastRefusal(ctx, async () => {
      const account = await action(params.id, memberOf(ctx))
      session.flash('success', `${done} "${account.name}"`)
    })

    response.redirect().toRoute('accounts.index')
  }
}
