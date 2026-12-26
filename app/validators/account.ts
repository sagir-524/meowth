import vine, { SimpleMessagesProvider } from '@vinejs/vine'
import { taka } from '#validators/money'
import type { HttpRequest } from '@adonisjs/core/http'
import type { AccountInput, AccountType } from '#services/accounts'

const messagesProvider = new SimpleMessagesProvider(
  {
    'required': 'Enter the {{ field }}',
    'maxLength': 'The {{ field }} must not be longer than {{ max }} characters',
    'enum': 'Choose the type of account',
    'number': 'Enter a day from 1 to 31',
    'withoutDecimals': 'Enter a day from 1 to 31',
    'range': 'Enter a day from 1 to 31',
    'type.required': 'Choose the type of account',
    'userId.number': 'Choose a person',
  },
  {
    name: 'name',
    openingBalance: 'opening balance',
    amountOwed: 'amount already owed',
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

const moneyAccount = vine.create({
  name: name(),
  openingBalance: taka({ allowNegative: true }),
  userId: vine.number().withoutDecimals().positive().optional(),
})

const newCard = vine.create({
  name: name(),
  amountOwed: taka(),
  creditLimit: taka(),
  statementDay: day(),
  dueDay: day(),
})

/** The amount owed may be left empty to keep an overpaid opening balance */
const existingCard = vine.create({
  name: name(),
  amountOwed: taka().optional(),
  creditLimit: taka(),
  statementDay: day(),
  dueDay: day(),
})

for (const validator of [accountTypeValidator, moneyAccount, newCard, existingCard]) {
  validator.messagesProvider = messagesProvider
}

/** Reads an account form, whose fields depend on the type */
export async function validateAccount(
  request: HttpRequest,
  type: AccountType,
  mode: 'create' | 'update'
): Promise<AccountInput> {
  if (type !== 'card') return request.validateUsing(moneyAccount)

  if (mode === 'create') return request.validateUsing(newCard)

  return request.validateUsing(existingCard)
}

export const countCashValidator = vine.create({ countedAmount: taka() })
countCashValidator.messagesProvider = messagesProvider
