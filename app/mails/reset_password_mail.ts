import { BaseMail } from '@adonisjs/mail'
import { appUrl } from '#services/mail/mail_service'
import { includeUnsubscribed } from '#services/mail/onesignal_transport'

/** The link to set a new password. It has nothing that anyone typed in it. */
export default class ResetPasswordMail extends BaseMail {
  subject = 'Set a new password for Meowth'

  constructor(private data: { email: string; token: string; hours: number }) {
    super()
  }

  prepare() {
    const { email, token, hours } = this.data
    const view = {
      hours,
      home: appUrl('/'),
      link: appUrl(`/reset-password/link?token=${token}`),
    }

    // About the person's own account, which they need it for
    includeUnsubscribed(this.message)
    this.message
      .to(email)
      // So that nobody's "out of office" answers it
      .header('Auto-Submitted', 'auto-generated')
      .htmlView('emails/reset_password_html', view)
      .textView('emails/reset_password_text', view)
  }
}
