import ace from '@adonisjs/core/services/ace'
import { BaseSeeder } from '@adonisjs/lucid/seeders'
import { errors } from '@vinejs/vine'
import { createUser, findUserByEmail } from '#services/user_accounts'

/**
 * Creates the household's default accounts, each with its cash account.
 * People who already have an account are skipped, so it can run again.
 */
export default class UserSeeder extends BaseSeeder {
  /**
   * The people to create. Never add passwords here: they are asked for at
   * hidden prompts.
   */
  static people: { fullName: string; email: string }[] = [
    { fullName: 'Sagir Hossain', email: 'sagir.hossain.524@gmail.com' },
    { fullName: 'Sarmin Akter Shanta', email: 'themedream1@gmail.com' },
  ]

  async run() {
    const { prompt, ui } = ace

    if (UserSeeder.people.length === 0) {
      ui.logger.warning('No people are listed in database/seeders/user_seeder.ts')
    }

    for (const person of UserSeeder.people) {
      if (await findUserByEmail(person.email)) {
        ui.logger.info(`${person.email} already has an account`)
        continue
      }

      const password = await prompt.secure(`Password for ${person.fullName}`)
      const passwordConfirmation = await prompt.secure(`Confirm password for ${person.fullName}`)

      try {
        const user = await createUser({ ...person, password, passwordConfirmation })
        ui.logger.success(`Created the account ${user.email}`)
      } catch (error) {
        if (!(error instanceof errors.E_VALIDATION_ERROR)) throw error
        // The seed command only prints the message, which would be "Validation failure"
        const messages = error.messages.map((one: { message: string }) => one.message)
        throw new Error(`${person.email}: ${messages.join('. ')}`)
      }
    }
  }
}
