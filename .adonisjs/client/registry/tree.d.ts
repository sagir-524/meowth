/* eslint-disable prettier/prettier */
import type { routes } from './index.ts'

export interface ApiDefinition {
  home: typeof routes['home']
  notifications: {
    unread: typeof routes['notifications.unread']
    index: typeof routes['notifications.index']
    markAllRead: typeof routes['notifications.mark_all_read']
    open: typeof routes['notifications.open']
    markRead: typeof routes['notifications.mark_read']
  }
  session: {
    create: typeof routes['session.create']
    store: typeof routes['session.store']
    destroy: typeof routes['session.destroy']
  }
  registration: {
    create: typeof routes['registration.create']
    store: typeof routes['registration.store']
  }
  emailVerification: {
    link: typeof routes['email_verification.link']
    confirm: typeof routes['email_verification.confirm']
    show: typeof routes['email_verification.show']
    resend: typeof routes['email_verification.resend']
    verify: typeof routes['email_verification.verify']
  }
  passwordReset: {
    create: typeof routes['password_reset.create']
    store: typeof routes['password_reset.store']
    link: typeof routes['password_reset.link']
    edit: typeof routes['password_reset.edit']
    update: typeof routes['password_reset.update']
  }
  legal: {
    terms: typeof routes['legal.terms']
    privacy: typeof routes['legal.privacy']
  }
  ownLogin: {
    deleted: typeof routes['own_login.deleted']
    show: typeof routes['own_login.show']
    destroy: typeof routes['own_login.destroy']
  }
  invitationAnswers: {
    link: typeof routes['invitation_answers.link']
    show: typeof routes['invitation_answers.show']
    accept: typeof routes['invitation_answers.accept']
    decline: typeof routes['invitation_answers.decline']
  }
  households: {
    create: typeof routes['households.create']
    store: typeof routes['households.store']
    open: typeof routes['households.open']
    show: typeof routes['households.show']
    destroy: typeof routes['households.destroy']
  }
  push: {
    key: typeof routes['push.key']
    store: typeof routes['push.store']
    destroy: typeof routes['push.destroy']
    test: typeof routes['push.test']
  }
  entryForm: {
    show: typeof routes['entry_form.show']
  }
  dashboard: typeof routes['dashboard']
  reports: {
    index: typeof routes['reports.index']
  }
  householdMembers: {
    leave: typeof routes['household_members.leave']
    remove: typeof routes['household_members.remove']
    passOn: typeof routes['household_members.pass_on']
  }
  invitations: {
    store: typeof routes['invitations.store']
    resend: typeof routes['invitations.resend']
    cancel: typeof routes['invitations.cancel']
  }
  transactions: {
    index: typeof routes['transactions.index']
    store: typeof routes['transactions.store']
    update: typeof routes['transactions.update']
    destroy: typeof routes['transactions.destroy']
  }
  attachments: {
    show: typeof routes['attachments.show']
  }
  accounts: {
    index: typeof routes['accounts.index']
    store: typeof routes['accounts.store']
    update: typeof routes['accounts.update']
    destroy: typeof routes['accounts.destroy']
    archive: typeof routes['accounts.archive']
    restore: typeof routes['accounts.restore']
    updateAccess: typeof routes['accounts.update_access']
    count: typeof routes['accounts.count']
  }
  scheduled: {
    index: typeof routes['scheduled.index']
    store: typeof routes['scheduled.store']
    update: typeof routes['scheduled.update']
    destroy: typeof routes['scheduled.destroy']
    pay: typeof routes['scheduled.pay']
  }
  loans: {
    index: typeof routes['loans.index']
    store: typeof routes['loans.store']
    show: typeof routes['loans.show']
    update: typeof routes['loans.update']
    updateSharing: typeof routes['loans.update_sharing']
    destroy: typeof routes['loans.destroy']
    storeRepayment: typeof routes['loans.store_repayment']
    updateRepayment: typeof routes['loans.update_repayment']
    destroyRepayment: typeof routes['loans.destroy_repayment']
  }
  budgets: {
    index: typeof routes['budgets.index']
    updateLimit: typeof routes['budgets.update_limit']
    removeUsualLimit: typeof routes['budgets.remove_usual_limit']
    noLimitThisMonth: typeof routes['budgets.no_limit_this_month']
    useUsualLimit: typeof routes['budgets.use_usual_limit']
    updateSavings: typeof routes['budgets.update_savings']
    removeSavings: typeof routes['budgets.remove_savings']
  }
  categories: {
    index: typeof routes['categories.index']
    store: typeof routes['categories.store']
    starter: typeof routes['categories.starter']
    update: typeof routes['categories.update']
    destroy: typeof routes['categories.destroy']
    archive: typeof routes['categories.archive']
    restore: typeof routes['categories.restore']
  }
  eventStream: typeof routes['event_stream']
  subscribe: typeof routes['subscribe']
  unsubscribe: typeof routes['unsubscribe']
}
