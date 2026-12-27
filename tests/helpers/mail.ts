import mail from '@adonisjs/mail/services/main'
import VerifyEmailMail from '#mails/verify_email_mail'
import { mailsSettled } from '#services/mails'

/** What "tests/bootstrap.ts" puts in place of the mail server */
type Fake = ReturnType<typeof mail.fake>
const fakeMail = () => mail.use() as unknown as Fake

/** For the setup of a test: those of others stay until then */
export const forgetMails = () => fakeMail().mails.clear()

/** The mails that asked this address to confirm it, the oldest first */
export async function verificationMails(email: string) {
  await mailsSettled()

  return fakeMail()
    .mails.sent()
    .filter((one) => one instanceof VerifyEmailMail && one.message.hasTo(email))
    .map(({ message }) => message.toObject().message)
}

/** The links in them, as paths to visit */
export async function verificationLinks(email: string) {
  const mails = await verificationMails(email)

  return mails.map(({ text }) => {
    const { pathname, search } = new URL(String(text).match(/https?:\S+\/verify-email\/\S+/)![0])
    return pathname + search
  })
}

export async function verificationLink(email: string) {
  const links = await verificationLinks(email)
  if (!links.length) throw new Error(`No link was sent to ${email}`)

  return links.at(-1)!
}

/** Every mail goes this way for a while, instead of being kept */
export function sendMailsWith(send: () => Promise<never>, cleanup: (undo: () => void) => void) {
  const fake = fakeMail()
  fake.send = send
  // Back to the method of its class
  cleanup(() => void delete (fake as Partial<Fake>).send)
}
