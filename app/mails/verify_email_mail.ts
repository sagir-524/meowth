import { BaseMail } from '@adonisjs/mail'
import { appUrl } from '#services/mail/mail_service'
import { includeUnsubscribed } from '#services/mail/onesignal_transport'

/**
 * Asks whoever has this address to confirm it. It does not repeat the name that
 * was typed: anyone can register with the address of someone else, and mail
 * programs turn even plain text such as "example.com" into a link.
 */
export default class VerifyEmailMail extends BaseMail {
  subject = 'Confirm your email address for Meowth'

  constructor(private data: { email: string; token: string; hours: number }) {
    super()
  }

  prepare() {
    const { email, token, hours } = this.data
    const view = {
      email,
      hours,
      home: appUrl('/'),
      link: appUrl(`/verify-email/link?token=${token}`),
    }

    // About the person's own account, which they need it for
    includeUnsubscribed(this.message)
    this.message
      .to(email)
      // So that nobody's "out of office" answers it
      .header('Auto-Submitted', 'auto-generated')
      .htmlView('emails/verify_email_html', view)
      .textView('emails/verify_email_text', view)
  }
}
