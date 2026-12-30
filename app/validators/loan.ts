import vine, { SimpleMessagesProvider } from '@vinejs/vine'
import { taka } from '#validators/money'

const account = 'Choose an account'
const direction = 'Choose lent or borrowed'

const messagesProvider = new SimpleMessagesProvider(
  {
    'required': 'Enter the {{ field }}',
    'maxLength': 'The {{ field }} must not be longer than {{ max }} characters',
    'direction.required': direction,
    'direction.enum': direction,
    'accountId.required': account,
    'accountId.number': account,
    'accountId.withoutDecimals': account,
    'accountId.positive': account,
  },
  { person: 'name of the person', amount: 'amount', date: 'date', note: 'note' }
)

const id = () => vine.number().withoutDecimals().positive()
const note = () => vine.string().trim().maxLength(500).nullable().optional()

/** The service checks the dates, and that the amount is above zero */
export const loanValidator = vine.create({
  person: vine.string().trim().maxLength(100),
  direction: vine.enum(['lent', 'borrowed'] as const),
  amount: taka(),
  date: vine.string(),
  dueOn: vine.string().nullable().optional(),
  note: note(),
  accountId: id().nullable().optional(),
  predatesApp: vine.boolean().optional(),
})

export const repaymentValidator = vine.create({
  amount: taka(),
  date: vine.string(),
  accountId: id(),
  note: note(),
})

/** Who a loan is shared with. Whoever is not among the people loses their share. */
export const loanSharingValidator = vine.create({
  everyone: vine.boolean(),
  people: vine
    .array(
      vine.object({
        userId: id(),
        shared: vine.boolean(),
        manage: vine.boolean(),
      })
    )
    .maxLength(500)
    .distinct('userId'),
})

for (const validator of [loanValidator, repaymentValidator, loanSharingValidator]) {
  validator.messagesProvider = messagesProvider
}
