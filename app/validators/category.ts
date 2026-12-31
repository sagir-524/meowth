import vine, { SimpleMessagesProvider } from '@vinejs/vine'
import type { HttpRequest } from '@adonisjs/core/http'
import type { CategoryInput } from '#services/planning/category_service'

const messagesProvider = new SimpleMessagesProvider(
  {
    required: 'Enter the {{ field }}',
    maxLength: 'The {{ field }} must not be longer than {{ max }} characters',
    enum: 'Choose income or expense',
    number: 'Choose a parent from the list',
    withoutDecimals: 'Choose a parent from the list',
    positive: 'Choose a parent from the list',
  },
  {
    name: 'name',
    kind: 'kind',
    parentId: 'parent',
  }
)

const name = () => vine.string().trim().minLength(1).maxLength(100)
const parentId = () => vine.number().withoutDecimals().positive().optional()

const newCategory = vine.create({
  name: name(),
  kind: vine.enum(['income', 'expense'] as const),
  parentId: parentId(),
})

const existingCategory = vine.create({
  name: name(),
  parentId: parentId(),
})

for (const validator of [newCategory, existingCategory]) {
  validator.messagesProvider = messagesProvider
}

/** A form sends an empty parent for "None", which reads as no parent */
export async function validateCategory(
  request: HttpRequest,
  mode: 'create' | 'update'
): Promise<CategoryInput> {
  const input =
    mode === 'create'
      ? await request.validateUsing(newCategory)
      : await request.validateUsing(existingCategory)

  return { ...input, parentId: input.parentId ?? null }
}
