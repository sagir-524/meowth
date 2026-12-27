import vine, { SimpleMessagesProvider } from '@vinejs/vine'
import { taka } from '#validators/money'

const category = 'Choose a category'
const account = 'Choose an account'
const person = 'Choose who it was for'
const frequency = 'Choose how often it is due'

const messagesProvider = new SimpleMessagesProvider(
  {
    'required': 'Enter the {{ field }}',
    'maxLength': 'The {{ field }} must not be longer than {{ max }} characters',
    'categoryId.required': category,
    'categoryId.number': category,
    'categoryId.withoutDecimals': category,
    'categoryId.positive': category,
    'personalForId.number': person,
    'personalForId.withoutDecimals': person,
    'personalForId.positive': person,
    'accountId.number': account,
    'accountId.withoutDecimals': account,
    'accountId.positive': account,
    'fromAccountId.required': account,
    'fromAccountId.number': account,
    'fromAccountId.withoutDecimals': account,
    'fromAccountId.positive': account,
    'frequency.required': frequency,
    'frequency.enum': frequency,
    'dueOn.required': 'Choose the due date that was paid',
  },
  { name: 'name', amount: 'amount', date: 'date', note: 'note' }
)

const id = () => vine.number().withoutDecimals().positive()

/** The service checks the dates, and that the amount is above zero */
export const scheduledItemValidator = vine.create({
  name: vine.string().trim().maxLength(100),
  amount: taka(),
  categoryId: id(),
  accountId: id().nullable().optional(),
  // Null is a household cost. Left out, a saved cost stays as it is.
  personalForId: id().nullable().optional(),
  frequency: vine.enum(['once', 'weekly', 'monthly', 'yearly'] as const),
  nextDueOn: vine.string().nullable().optional(),
  note: vine.string().trim().maxLength(500).nullable().optional(),
})

export const scheduledPaymentValidator = vine.create({
  dueOn: vine.string(),
  amount: taka(),
  date: vine.string(),
  fromAccountId: id(),
})

for (const validator of [scheduledItemValidator, scheduledPaymentValidator]) {
  validator.messagesProvider = messagesProvider
}
