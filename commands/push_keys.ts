import { BaseCommand, flags } from '@adonisjs/core/ace'

export default class PushKeys extends BaseCommand {
  static commandName = 'push:keys'
  static description = 'Add the keys that web push needs to .env, if it has none'

  @flags.boolean({ description: 'Only print a new pair, private key included. Changes no file' })
  declare print: boolean

  @flags.string({ description: 'Contact for the push services: an email or https address' })
  declare subject?: string

  async run() {
    if (this.print) {
      const { generateVAPIDKeys } = await import('web-push')
      const { publicKey, privateKey } = generateVAPIDKeys()
      console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}`)
      return
    }

    const { addPushKeys, PushKeyFileError } = await import('#services/alerts/push_key_file')
    try {
      const added = await addPushKeys(
        this.app.makePath('.env'),
        async () =>
          this.subject ?? this.prompt.ask('Your email address, as a contact for the push services')
      )
      if (added.length === 0) {
        this.logger.info('.env already has the web push keys, so nothing was changed')
        return
      }

      this.logger.success(`Added ${added.join(', ')} to .env`)
      this.logger.info('Restart the web server and the worker. Both need the same keys')
    } catch (error) {
      if (!(error instanceof PushKeyFileError)) throw error
      this.logger.error(error.message)
      this.exitCode = 1
    }
  }
}
