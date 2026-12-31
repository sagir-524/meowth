import vine, { SimpleMessagesProvider } from '@vinejs/vine'
import { MAX_AMOUNT } from '#shared/money'
import { taka } from '#validators/money'
import type { HttpRequest } from '@adonisjs/core/http'
import type { AccountInput, AccountType } from '#services/accounts/account_service'

const messagesProvider = new SimpleMessagesProvider(
  {
    'required': 'Enter the {{ field }}',
    'maxLength': 'The {{ field }} must not be longer than {{ max }} characters',
    'enum': 'Choose the type of account',
    'number': 'Enter a day from 1 to 31',
    'withoutDecimals': 'Enter a day from 1 to 31',
    'range': 'Enter a day from 1 to 31',
    'type.required': 'Choose the type of account',
    'amountOwed.required': 'Enter the amount, or 0',
    'openingSide.enum': 'Choose owed or overpaid',
  },
  {
    name: 'name',
    openingBalance: 'opening balance',
    creditLimit: 'credit limit',
    statementDay: 'statement day',
    dueDay: 'due day',
    countedAmount: 'amount counted',
  }
)

const name = () => vine.string().trim().minLength(1).maxLength(100)
const day = () => vine.number().withoutDecimals().range([1, 31])

export const accountTypeValidator = vine.create({
  type: vine.enum(['bank', 'wallet', 'cash', 'card'] as const),
})

/**
 * The opening balance that an account has can be over the limit, as those of deleted
 * households were added to it. It must not keep anyone from changing the name.
 */
type OpeningMeta = { largestOpening: number }
const largest = ({ largestOpening }: Record<string, any>) => largestOpening

/** What the form showed, in paisa. See "AccountInput". */
const openingWas = () => vine.number().withoutDecimals().optional()

const moneyAccount = vine.withMetaData<OpeningMeta>().create({
  name: name(),
  openingBalance: taka({ allowNegative: true, largest }),
  openingWas: openingWas(),
})

const card = vine.withMetaData<OpeningMeta>().create({
  name: name(),
  /** Which way the starting amount goes. Owed if left out. */
  openingSide: vine.enum(['owed', 'overpaid'] as const).optional(),
  amountOwed: taka({ largest }),
  openingWas: openingWas(),
  creditLimit: taka(),
  statementDay: day(),
  dueDay: day(),
})

/** What someone sends who may change the account but not see its balance */
const moneyAccountWithoutBalance = vine.create({ name: name() })

const cardWithoutBalance = vine.create({
  name: name(),
  statementDay: day(),
  dueDay: day(),
})

/** What other members of the household may do with an account */
export const accountAccessValidator = vine.create({
  people: vine
    .array(
      vine.object({
        userId: vine.number().withoutDecimals().positive(),
        view: vine.boolean(),
        spend: vine.boolean(),
        manage: vine.boolean(),
      })
    )
    .minLength(1)
    .maxLength(500)
    .distinct('userId'),
})

for (const validator of [
  accountAccessValidator,
  accountTypeValidator,
  moneyAccount,
  card,
  moneyAccountWithoutBalance,
  cardWithoutBalance,
]) {
  validator.messagesProvider = messagesProvider
}

/**
 * Reads an account form, whose fields depend on the type. Without "seesBalance",
 * the figures that give the balance away are not even looked at. "opening" is what an
 * account that is changed has now.
 */
export async function validateAccount(
  request: HttpRequest,
  type: AccountType,
  { seesBalance, opening = 0 }: { seesBalance: boolean; opening?: number }
): Promise<AccountInput> {
  if (!seesBalance) {
    return request.validateUsing(type === 'card' ? cardWithoutBalance : moneyAccountWithoutBalance)
  }
  const meta = { largestOpening: Math.max(MAX_AMOUNT, Math.abs(opening)) }
  if (type !== 'card') return request.validateUsing(moneyAccount, { meta })

  const { openingSide, amountOwed, ...input } = await request.validateUsing(card, { meta })

  return { ...input, amountOwed: openingSide === 'overpaid' ? -amountOwed : amountOwed }
}

export const countCashValidator = vine.create({ countedAmount: taka() })
countCashValidator.messagesProvider = messagesProvider
