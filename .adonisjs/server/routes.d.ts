import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'home': { paramsTuple?: []; params?: {} }
    'notifications.unread': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'session.store': { paramsTuple?: []; params?: {} }
    'registration.create': { paramsTuple?: []; params?: {} }
    'registration.store': { paramsTuple?: []; params?: {} }
    'email_verification.link': { paramsTuple?: []; params?: {} }
    'email_verification.confirm': { paramsTuple?: []; params?: {} }
    'password_reset.create': { paramsTuple?: []; params?: {} }
    'password_reset.store': { paramsTuple?: []; params?: {} }
    'password_reset.link': { paramsTuple?: []; params?: {} }
    'password_reset.edit': { paramsTuple?: []; params?: {} }
    'password_reset.update': { paramsTuple?: []; params?: {} }
    'legal.terms': { paramsTuple?: []; params?: {} }
    'legal.privacy': { paramsTuple?: []; params?: {} }
    'own_login.deleted': { paramsTuple?: []; params?: {} }
    'invitation_answers.link': { paramsTuple?: []; params?: {} }
    'invitation_answers.show': { paramsTuple?: []; params?: {} }
    'email_verification.show': { paramsTuple?: []; params?: {} }
    'email_verification.resend': { paramsTuple?: []; params?: {} }
    'email_verification.verify': { paramsTuple?: []; params?: {} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'own_login.show': { paramsTuple?: []; params?: {} }
    'own_login.destroy': { paramsTuple?: []; params?: {} }
    'households.create': { paramsTuple?: []; params?: {} }
    'households.store': { paramsTuple?: []; params?: {} }
    'households.open': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invitation_answers.accept': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invitation_answers.decline': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'notifications.index': { paramsTuple?: []; params?: {} }
    'notifications.mark_all_read': { paramsTuple?: []; params?: {} }
    'notifications.open': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'notifications.mark_read': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'push.key': { paramsTuple?: []; params?: {} }
    'push.store': { paramsTuple?: []; params?: {} }
    'push.destroy': { paramsTuple?: []; params?: {} }
    'push.test': { paramsTuple?: []; params?: {} }
    'entry_form.show': { paramsTuple?: []; params?: {} }
    'dashboard': { paramsTuple?: []; params?: {} }
    'reports.index': { paramsTuple?: []; params?: {} }
    'households.show': { paramsTuple?: []; params?: {} }
    'households.destroy': { paramsTuple?: []; params?: {} }
    'household_members.leave': { paramsTuple?: []; params?: {} }
    'household_members.remove': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'household_members.pass_on': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invitations.store': { paramsTuple?: []; params?: {} }
    'invitations.resend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invitations.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.index': { paramsTuple?: []; params?: {} }
    'transactions.store': { paramsTuple?: []; params?: {} }
    'transactions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'attachments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.index': { paramsTuple?: []; params?: {} }
    'accounts.store': { paramsTuple?: []; params?: {} }
    'accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.restore': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.update_access': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.count': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'scheduled.index': { paramsTuple?: []; params?: {} }
    'scheduled.store': { paramsTuple?: []; params?: {} }
    'scheduled.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'scheduled.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'scheduled.pay': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.index': { paramsTuple?: []; params?: {} }
    'loans.store': { paramsTuple?: []; params?: {} }
    'loans.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.update_sharing': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.store_repayment': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.update_repayment': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'entryId': ParamValue} }
    'loans.destroy_repayment': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'entryId': ParamValue} }
    'budgets.index': { paramsTuple?: []; params?: {} }
    'budgets.update_limit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'budgets.remove_usual_limit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'budgets.no_limit_this_month': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'month': ParamValue} }
    'budgets.use_usual_limit': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'month': ParamValue} }
    'budgets.update_savings': { paramsTuple?: []; params?: {} }
    'budgets.remove_savings': { paramsTuple?: []; params?: {} }
    'categories.index': { paramsTuple?: []; params?: {} }
    'categories.store': { paramsTuple?: []; params?: {} }
    'categories.starter': { paramsTuple?: []; params?: {} }
    'categories.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'categories.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'categories.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'categories.restore': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'event_stream': { paramsTuple?: []; params?: {} }
    'subscribe': { paramsTuple?: []; params?: {} }
    'unsubscribe': { paramsTuple?: []; params?: {} }
  }
  GET: {
    'home': { paramsTuple?: []; params?: {} }
    'notifications.unread': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'registration.create': { paramsTuple?: []; params?: {} }
    'email_verification.link': { paramsTuple?: []; params?: {} }
    'email_verification.confirm': { paramsTuple?: []; params?: {} }
    'password_reset.create': { paramsTuple?: []; params?: {} }
    'password_reset.link': { paramsTuple?: []; params?: {} }
    'password_reset.edit': { paramsTuple?: []; params?: {} }
    'legal.terms': { paramsTuple?: []; params?: {} }
    'legal.privacy': { paramsTuple?: []; params?: {} }
    'own_login.deleted': { paramsTuple?: []; params?: {} }
    'invitation_answers.link': { paramsTuple?: []; params?: {} }
    'invitation_answers.show': { paramsTuple?: []; params?: {} }
    'email_verification.show': { paramsTuple?: []; params?: {} }
    'own_login.show': { paramsTuple?: []; params?: {} }
    'households.create': { paramsTuple?: []; params?: {} }
    'notifications.index': { paramsTuple?: []; params?: {} }
    'push.key': { paramsTuple?: []; params?: {} }
    'entry_form.show': { paramsTuple?: []; params?: {} }
    'dashboard': { paramsTuple?: []; params?: {} }
    'reports.index': { paramsTuple?: []; params?: {} }
    'households.show': { paramsTuple?: []; params?: {} }
    'transactions.index': { paramsTuple?: []; params?: {} }
    'attachments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.index': { paramsTuple?: []; params?: {} }
    'scheduled.index': { paramsTuple?: []; params?: {} }
    'loans.index': { paramsTuple?: []; params?: {} }
    'loans.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'budgets.index': { paramsTuple?: []; params?: {} }
    'categories.index': { paramsTuple?: []; params?: {} }
    'event_stream': { paramsTuple?: []; params?: {} }
  }
  HEAD: {
    'home': { paramsTuple?: []; params?: {} }
    'notifications.unread': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'registration.create': { paramsTuple?: []; params?: {} }
    'email_verification.link': { paramsTuple?: []; params?: {} }
    'email_verification.confirm': { paramsTuple?: []; params?: {} }
    'password_reset.create': { paramsTuple?: []; params?: {} }
    'password_reset.link': { paramsTuple?: []; params?: {} }
    'password_reset.edit': { paramsTuple?: []; params?: {} }
    'legal.terms': { paramsTuple?: []; params?: {} }
    'legal.privacy': { paramsTuple?: []; params?: {} }
    'own_login.deleted': { paramsTuple?: []; params?: {} }
    'invitation_answers.link': { paramsTuple?: []; params?: {} }
    'invitation_answers.show': { paramsTuple?: []; params?: {} }
    'email_verification.show': { paramsTuple?: []; params?: {} }
    'own_login.show': { paramsTuple?: []; params?: {} }
    'households.create': { paramsTuple?: []; params?: {} }
    'notifications.index': { paramsTuple?: []; params?: {} }
    'push.key': { paramsTuple?: []; params?: {} }
    'entry_form.show': { paramsTuple?: []; params?: {} }
    'dashboard': { paramsTuple?: []; params?: {} }
    'reports.index': { paramsTuple?: []; params?: {} }
    'households.show': { paramsTuple?: []; params?: {} }
    'transactions.index': { paramsTuple?: []; params?: {} }
    'attachments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.index': { paramsTuple?: []; params?: {} }
    'scheduled.index': { paramsTuple?: []; params?: {} }
    'loans.index': { paramsTuple?: []; params?: {} }
    'loans.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'budgets.index': { paramsTuple?: []; params?: {} }
    'categories.index': { paramsTuple?: []; params?: {} }
    'event_stream': { paramsTuple?: []; params?: {} }
  }
  POST: {
    'session.store': { paramsTuple?: []; params?: {} }
    'registration.store': { paramsTuple?: []; params?: {} }
    'password_reset.store': { paramsTuple?: []; params?: {} }
    'password_reset.update': { paramsTuple?: []; params?: {} }
    'email_verification.resend': { paramsTuple?: []; params?: {} }
    'email_verification.verify': { paramsTuple?: []; params?: {} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'own_login.destroy': { paramsTuple?: []; params?: {} }
    'households.store': { paramsTuple?: []; params?: {} }
    'households.open': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invitation_answers.accept': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invitation_answers.decline': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'notifications.mark_all_read': { paramsTuple?: []; params?: {} }
    'notifications.open': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'notifications.mark_read': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'push.store': { paramsTuple?: []; params?: {} }
    'push.test': { paramsTuple?: []; params?: {} }
    'households.destroy': { paramsTuple?: []; params?: {} }
    'household_members.leave': { paramsTuple?: []; params?: {} }
    'household_members.remove': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'household_members.pass_on': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invitations.store': { paramsTuple?: []; params?: {} }
    'invitations.resend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invitations.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.store': { paramsTuple?: []; params?: {} }
    'accounts.store': { paramsTuple?: []; params?: {} }
    'accounts.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.restore': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.count': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'scheduled.store': { paramsTuple?: []; params?: {} }
    'scheduled.pay': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.store': { paramsTuple?: []; params?: {} }
    'loans.store_repayment': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'budgets.no_limit_this_month': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'month': ParamValue} }
    'categories.store': { paramsTuple?: []; params?: {} }
    'categories.starter': { paramsTuple?: []; params?: {} }
    'categories.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'categories.restore': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'subscribe': { paramsTuple?: []; params?: {} }
    'unsubscribe': { paramsTuple?: []; params?: {} }
  }
  DELETE: {
    'push.destroy': { paramsTuple?: []; params?: {} }
    'transactions.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'scheduled.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.destroy_repayment': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'entryId': ParamValue} }
    'budgets.remove_usual_limit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'budgets.use_usual_limit': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'month': ParamValue} }
    'budgets.remove_savings': { paramsTuple?: []; params?: {} }
    'categories.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  PUT: {
    'transactions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.update_access': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'scheduled.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.update_sharing': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.update_repayment': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'entryId': ParamValue} }
    'budgets.update_limit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'budgets.update_savings': { paramsTuple?: []; params?: {} }
    'categories.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}