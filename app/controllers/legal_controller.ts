import { MAX_ACCOUNTS } from '#services/accounts/account_service'
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_SIZE,
  MAX_HOUSEHOLD_STORAGE,
} from '#services/attachments/attachment_rules'
import { RESET_PASSWORD_HOURS, VERIFY_EMAIL_HOURS } from '#services/auth/email_token_service'
import { MAX_HOUSEHOLDS } from '#services/households/household_service'
import { INVITATION_DAYS } from '#services/households/invitation_service'
import { LEGAL_CHANGED_ON, LEGAL_DETAILS } from '#services/system/legal'
import type { HttpContext } from '@adonisjs/core/http'

const MB = 1024 * 1024

/** Numbers that the pages state, from where the app enforces them */
const limits = {
  households: MAX_HOUSEHOLDS,
  accounts: MAX_ACCOUNTS,
  householdStorageMb: MAX_HOUSEHOLD_STORAGE / MB,
  fileMb: MAX_ATTACHMENT_SIZE / MB,
  filesPerEntry: MAX_ATTACHMENTS,
  invitationDays: INVITATION_DAYS,
  confirmHours: VERIFY_EMAIL_HOURS,
  resetHours: RESET_PASSWORD_HOURS,
}

/** The terms and the privacy page, open to everyone */
export default class LegalController {
  async terms({ inertia }: HttpContext) {
    return inertia.render('legal/terms', {
      changedOn: LEGAL_CHANGED_ON.terms,
      details: LEGAL_DETAILS,
      limits,
    })
  }

  async privacy({ inertia }: HttpContext) {
    return inertia.render('legal/privacy', {
      changedOn: LEGAL_CHANGED_ON.privacy,
      details: LEGAL_DETAILS,
      limits,
    })
  }
}
