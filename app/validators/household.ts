import vine, { SimpleMessagesProvider } from '@vinejs/vine'

export const householdValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(100),
})
householdValidator.messagesProvider = new SimpleMessagesProvider({
  required: 'Enter a name for the household',
  maxLength: 'The {{ field }} must not be longer than {{ max }} characters',
})
