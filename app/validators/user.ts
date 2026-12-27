import vine, { SimpleMessagesProvider } from '@vinejs/vine'

/**
 * Shared rules for email and password. Emails are stored and looked up in
 * lower case.
 */
const email = () => vine.string().trim().email().maxLength(254).toLowerCase()

/**
 * The web forms trim surrounding whitespace from every input, so a password
 * starting or ending with a space could never be used to sign in.
 */
const password = () =>
  vine
    .string()
    .minLength(8)
    .maxLength(32)
    .regex(/^\S(.*\S)?$/s)

export const EMAIL_TAKEN = 'An account with this email already exists'

const messagesProvider = new SimpleMessagesProvider(
  {
    'required': 'The {{ field }} is required',
    'email': 'Enter a valid email address',
    'database.unique': EMAIL_TAKEN,
    'minLength': 'The {{ field }} must have at least {{ min }} characters',
    'maxLength': 'The {{ field }} must not be longer than {{ max }} characters',
    'regex': 'The {{ field }} must not start or end with a space',
    'sameAs': 'The passwords do not match',
  },
  { fullName: 'full name', passwordConfirmation: 'password confirmation' }
)

const newUser = {
  fullName: vine.string().trim().minLength(1).maxLength(255),
  email: email(),
  password: password(),
  passwordConfirmation: vine.string().sameAs('password'),
}

/**
 * Validator to use when creating an account
 */
export const createUserValidator = vine.create({
  ...newUser,
  email: email().unique({ table: 'users', column: 'email' }),
})
createUserValidator.messagesProvider = messagesProvider

/** The same rules without a look at who has an account, which is counted first */
export const registrationValidator = vine.create(newUser)
registrationValidator.messagesProvider = messagesProvider

/**
 * Validator to use when setting a new password for an existing account
 */
export const newPasswordValidator = vine.create({
  password: password(),
  passwordConfirmation: vine.string().sameAs('password'),
})
newPasswordValidator.messagesProvider = messagesProvider

export const emailValidator = vine.create({ email: email() })
emailValidator.messagesProvider = messagesProvider

/**
 * Validator to use before validating user credentials
 * during login
 */
export const loginValidator = vine.create({
  email: email(),
  password: vine.string(),
  remember: vine.boolean().optional(),
})
