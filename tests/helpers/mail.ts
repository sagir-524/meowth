import mail from '@adonisjs/mail/services/main'
import VerifyEmailMail from '#mails/verify_email_mail'
import ResetPasswordMail from '#mails/reset_password_mail'
import InvitationMail from '#mails/invitation_mail'
import { mailsSettled } from '#services/mail/mail_service'
import { resetLinksSettled } from '#services/auth/password_reset_service'

/** What "tests/bootstrap.ts" puts in place of the mail server */
type Fake = ReturnType<typeof mail.fake>
const fakeMail = () => mail.use() as unknown as Fake

/** For the setup of a test: those of others stay until then */
export const forgetMails = () => fakeMail().mails.clear()

type MailClass = typeof VerifyEmailMail | typeof ResetPasswordMail | typeof InvitationMail

/** Those of this kind that went to this address, the oldest first */
async function mailsTo(kind: MailClass, email: string) {
  // These are sent after their request has been answered, but for confirmations
  await resetLinksSettled()
  await mailsSettled()

  return fakeMail()
    .mails.sent()
    .filter((one) => one instanceof kind && one.message.hasTo(email))
    .map(({ message }) => message.toObject().message)
}

async function linksTo(kind: MailClass, email: string, path: RegExp) {
  const mails = await mailsTo(kind, email)

  return mails.map(({ text }) => {
    const { pathname, search } = new URL(String(text).match(path)![0])
    return pathname + search
  })
}

function latest(links: string[], email: string) {
  if (!links.length) throw new Error(`No link was sent to ${email}`)

  return links.at(-1)!
}

/** The mails that asked this address to confirm it, the oldest first */
export const verificationMails = (email: string) => mailsTo(VerifyEmailMail, email)

/** The links in them, as paths to visit */
export const verificationLinks = (email: string) =>
  linksTo(VerifyEmailMail, email, /https?:\S+\/verify-email\/\S+/)

export async function verificationLink(email: string) {
  return latest(await verificationLinks(email), email)
}

/** The mails with a link to set a new password */
export const resetMails = (email: string) => mailsTo(ResetPasswordMail, email)

export const resetLinks = (email: string) =>
  linksTo(ResetPasswordMail, email, /https?:\S+\/reset-password\/\S+/)

export async function resetLink(email: string) {
  return latest(await resetLinks(email), email)
}

/** The mails with a link to an invitation */
export const invitationMails = (email: string) => mailsTo(InvitationMail, email)

export const invitationLinks = (email: string) =>
  linksTo(InvitationMail, email, /https?:\S+\/invitation\/\S+/)

export async function invitationLink(email: string) {
  return latest(await invitationLinks(email), email)
}

/** Every mail goes this way for a while, instead of being kept */
export function sendMailsWith(
  send: (message: unknown) => Promise<unknown>,
  cleanup: (undo: () => void) => void
) {
  const fake = fakeMail()
  fake.send = send as Fake['send']
  // Back to the method of its class
  cleanup(() => void delete (fake as Partial<Fake>).send)
}
