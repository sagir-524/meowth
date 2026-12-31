import { BaseMail } from '@adonisjs/mail'
import { appUrl } from '#services/mail/mail_service'

/**
 * Asks someone to join a household. It goes to strangers, so it has no names in
 * it that people typed, neither of the household nor of the inviter: those could
 * carry a message or a link. The page that it leads to shows them.
 */
export default class InvitationMail extends BaseMail {
  subject = 'You are invited to a household in Meowth'

  constructor(private data: { email: string; token: string; inviter: string; days: number }) {
    super()
  }

  prepare() {
    const { email, token, inviter, days } = this.data
    const view = {
      email,
      inviter: plainAddress(inviter),
      days,
      home: appUrl('/'),
      link: appUrl(`/invitation/link?token=${token}`),
    }

    this.message
      .to(email)
      // So that nobody's "out of office" answers it
      .header('Auto-Submitted', 'auto-generated')
      .htmlView('emails/invitation_html', view)
      .textView('emails/invitation_text', view)
  }
}

/**
 * The confirmed address of the inviter, or null for an unusual one. An address can
 * have a path or whole sentences before the "@", and its owner chooses them.
 */
export function plainAddress(email: string): string | null {
  const isPlain = email.length <= 60 && /^(?!www\.)[a-z0-9._+-]+@[a-z0-9.-]+$/.test(email)

  return isPlain ? email : null
}
