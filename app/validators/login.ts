import vine, { SimpleMessagesProvider } from '@vinejs/vine'

/** Whether it is the right one is for the service to say */
export const deleteLoginValidator = vine.create({ password: vine.string() })
deleteLoginValidator.messagesProvider = new SimpleMessagesProvider({
  required: 'Enter your password',
  string: 'Enter your password',
})
