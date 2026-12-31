import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { errors } from '@vinejs/vine'

export default class UserResetPassword extends BaseCommand {
  static commandName = 'user:reset-password'
  static description = 'Set a new password for an account and sign it out everywhere'
  static options: CommandOptions = { startApp: true }

  async run() {
    // Imported here because models and services need the booted app
    const { findUserByEmail, resetPassword } = await import('#services/auth/user_account_service')

    try {
      const email = await this.prompt.ask('Email')
      const user = await findUserByEmail(email)
      if (!user) {
        this.logger.error('No account has this email')
        this.exitCode = 1
        return
      }

      // Passwords are only ever read from hidden prompts, never from arguments
      await resetPassword(user, {
        password: await this.prompt.secure('New password'),
        passwordConfirmation: await this.prompt.secure('Confirm password'),
      })
      this.logger.success(`Password changed. ${user.email} is signed out on every device`)
    } catch (error) {
      if (!(error instanceof errors.E_VALIDATION_ERROR)) throw error
      for (const { message } of error.messages) this.logger.error(message)
      this.exitCode = 1
    }
  }
}
