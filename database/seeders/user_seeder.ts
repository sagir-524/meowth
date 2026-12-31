import type User from '#models/user'
import ace from '@adonisjs/core/services/ace'
import { BaseSeeder } from '@adonisjs/lucid/seeders'
import { errors } from '@vinejs/vine'
import {
  createHousehold,
  householdsOf,
  joinHousehold,
} from '#services/households/household_service'
import { createUser, findUserByEmail } from '#services/auth/user_account_service'

/**
 * Creates the default people and puts them in one household, "Home", which the
 * first of them owns. Accounts that exist are kept, and so are the households of
 * people who have any, so it can run again.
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

    /** The household of the people before, which the next one joins */
    let homeId: number | undefined

    for (const person of UserSeeder.people) {
      const existing = await findUserByEmail(person.email)
      if (existing) {
        ui.logger.info(`${person.email} already has an account`)
        homeId = await this.#settle(existing, homeId)
        continue
      }

      const password = await prompt.secure(`Password for ${person.fullName}`)
      const passwordConfirmation = await prompt.secure(`Confirm password for ${person.fullName}`)

      try {
        const user = await createUser({ ...person, password, passwordConfirmation })
        homeId = await this.#settle(user, homeId)
        ui.logger.success(`Created the account ${user.email}`)
      } catch (error) {
        if (!(error instanceof errors.E_VALIDATION_ERROR)) throw error
        // The seed command only prints the message, which would be "Validation failure"
        const messages = error.messages.map((one: { message: string }) => one.message)
        throw new Error(`${person.email}: ${messages.join('. ')}`)
      }
    }
  }

  /**
   * Gives someone without a household one, and returns the one to share. That is
   * never one they were only invited to, which is not theirs to add people to.
   */
  async #settle(user: User, homeId?: number) {
    const households = await householdsOf(user)
    if (households.length) return homeId ?? households.find((one) => one.ownerId === user.id)?.id

    const { id } = homeId
      ? await joinHousehold(homeId, user)
      : await createHousehold({ name: 'Home' }, user)
    return id
  }
}
