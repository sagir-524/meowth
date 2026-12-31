/**
 * Loaded with "--import" before the entry file of the app in another process
 * (see "app_process.ts"). It shortens how long a stop may take, and lets a signal
 * send a mail, as the worker has no other way to be asked for one.
 */

import { STOP } from '#services/workflows/stopping_service'

STOP.work = Number(process.env.TEST_STOP_WORK || STOP.work)
STOP.closing = Number(process.env.TEST_STOP_CLOSING || STOP.closing)

process.on('SIGUSR2', async () => {
  const { sendMail } = await import('#services/mail/mail_service')
  const { default: ResetPasswordMail } = await import('#mails/reset_password_mail')
  sendMail(new ResetPasswordMail({ email: 'worker@example.com', token: 'x', hours: 1 }))
})
