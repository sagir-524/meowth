import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { errors } from '@vinejs/vine'

export default class UserCreate extends BaseCommand {
  static commandName = 'user:create'
  static description = 'Create an account for a person, who then creates a household in the app'
  static options: CommandOptions = { startApp: true }

  async run() {
    // Imported here because models and services need the booted app
    const { createUser } = await import('#services/auth/user_account_service')

    // Passwords are only ever read from hidden prompts, never from arguments
    const data = {
      fullName: await this.prompt.ask('Full name'),
      email: await this.prompt.ask('Email'),
      password: await this.prompt.secure('Password'),
      passwordConfirmation: await this.prompt.secure('Confirm password'),
    }

    try {
      const user = await createUser(data)
      this.logger.success(`Created the account ${user.email}`)
      this.logger.info('They are asked to create a household when they sign in')
    } catch (error) {
      if (!(error instanceof errors.E_VALIDATION_ERROR)) throw error
      for (const { message } of error.messages) this.logger.error(message)
      this.exitCode = 1
    }
  }
}
