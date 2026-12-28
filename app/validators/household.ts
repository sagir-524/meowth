import vine, { SimpleMessagesProvider } from '@vinejs/vine'

/** Whether it is the right name is for the service to say */
export const deleteHouseholdValidator = vine.create({ name: vine.string().trim() })
deleteHouseholdValidator.messagesProvider = new SimpleMessagesProvider({
  required: 'Type the name of the household',
  string: 'Type the name of the household',
})

export const householdValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(100),
})
householdValidator.messagesProvider = new SimpleMessagesProvider({
  required: 'Enter a name for the household',
  maxLength: 'The {{ field }} must not be longer than {{ max }} characters',
})
