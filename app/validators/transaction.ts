import vine, { SimpleMessagesProvider } from '@vinejs/vine'
import { taka } from '#validators/money'
import { currentMonth, isMonth } from '#utils/dates'
import { readPeriod } from '#validators/period'
import type { HttpRequest } from '@adonisjs/core/http'
import type { EntryInput } from '#services/ledger/ledger_service'
import type { EntryFilters } from '#services/ledger/entry_query_service'

const account = 'Choose an account'
const category = 'Choose a category'
const person = 'Choose who it was for'

const messagesProvider = new SimpleMessagesProvider(
  {
    'required': 'Enter the {{ field }}',
    'maxLength': 'The {{ field }} must not be longer than {{ max }} characters',
    'enum': 'Choose income, expense or transfer',
    'type.required': 'Choose income, expense or transfer',
    'fromAccountId.required': account,
    'fromAccountId.number': account,
    'fromAccountId.withoutDecimals': account,
    'fromAccountId.positive': account,
    'toAccountId.required': account,
    'toAccountId.number': account,
    'toAccountId.withoutDecimals': account,
    'toAccountId.positive': account,
    'categoryId.required': category,
    'categoryId.number': category,
    'categoryId.withoutDecimals': category,
    'categoryId.positive': category,
    'personalForId.number': person,
    'personalForId.withoutDecimals': person,
    'personalForId.positive': person,
  },
  { amount: 'amount', date: 'date', note: 'note' }
)

const id = () => vine.number().withoutDecimals().positive()

const details = {
  amount: taka(),
  // The ledger checks that it is a real date, today or earlier
  date: vine.string(),
  note: vine.string().trim().maxLength(500).optional(),
}

const typeValidator = vine.create({ type: vine.enum(['income', 'expense', 'transfer'] as const) })
const income = vine.create({ ...details, toAccountId: id(), categoryId: id() })
const expense = vine.create({
  ...details,
  fromAccountId: id(),
  categoryId: id(),
  // Null is a household cost. Left out, a saved entry stays as it is.
  personalForId: id().nullable().optional(),
})
const transfer = vine.create({ ...details, fromAccountId: id(), toAccountId: id() })

for (const validator of [typeValidator, income, expense, transfer]) {
  validator.messagesProvider = messagesProvider
}

/** Reads the entry form, whose fields depend on the type */
export async function validateEntry(request: HttpRequest): Promise<EntryInput> {
  const { type } = await request.validateUsing(typeValidator)

  if (type === 'income') {
    const { note, ...input } = await request.validateUsing(income)
    return { ...input, type, note: note ?? null }
  }
  if (type === 'expense') {
    const { note, ...input } = await request.validateUsing(expense)
    return { ...input, type, note: note ?? null }
  }

  const { note, ...input } = await request.validateUsing(transfer)
  return { ...input, type, note: note ?? null }
}

const removals = vine.create({
  removeAttachmentIds: vine.array(id()).maxLength(100).optional(),
})

/** The attachments marked for removal on the entry form */
export async function validateRemovals(request: HttpRequest): Promise<number[]> {
  const { removeAttachmentIds } = await request.validateUsing(removals)
  return removeAttachmentIds ?? []
}

/**
 * The list's filters from the query string. They come from links and
 * bookmarks, so a bad value is ignored instead of being reported.
 */
export function readFilters(query: Record<string, unknown>): EntryFilters {
  const text = (key: string) => {
    const value = query[key]
    return typeof value === 'string' ? value.trim() : ''
  }
  const number = (key: string) => {
    const value = text(key)
    return /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2_147_483_647 ? Number(value) : null
  }

  const period = readPeriod(query)
  const month = text('month')
  const thisMonth = currentMonth()
  // As on the reports page. No entry can be in the future
  const started = isMonth(month) && month <= thisMonth
  const forWhom = text('for')
  const type = text('type')
  // A null character is not allowed in PostgreSQL text
  const search = text('q').replaceAll('\0', '').slice(0, 100)

  return {
    period,
    month: period || month === 'all' ? null : started ? month : thisMonth,
    type: type === 'income' || type === 'expense' || type === 'transfer' ? type : null,
    accountId: number('account'),
    categoryId: number('category'),
    personId: number('person'),
    forWhom: forWhom === 'household' || forWhom === 'personal' ? forWhom : number('for'),
    search: search || null,
    page: number('page') ?? 1,
  }
}
