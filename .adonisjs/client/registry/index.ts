/* eslint-disable prettier/prettier */
import type { AdonisEndpoint } from '@tuyau/core/types'
import type { Registry } from './schema.d.ts'
import type { ApiDefinition } from './tree.d.ts'

export type { Route, Path } from './schema.d.ts'

const placeholder: any = {}

const routes = {
  'home': {
    methods: ["GET","HEAD"],
    pattern: '/',
    tokens: [[0,"/"]],
    types: placeholder as Registry['home']['types'],
  },
  'notifications.unread': {
    methods: ["GET","HEAD"],
    pattern: '/notifications/unread',
    tokens: [[0,"notifications"],[0,"unread"]],
    types: placeholder as Registry['notifications.unread']['types'],
  },
  'session.create': {
    methods: ["GET","HEAD"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['session.create']['types'],
  },
  'session.store': {
    methods: ["POST"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['session.store']['types'],
  },
  'registration.create': {
    methods: ["GET","HEAD"],
    pattern: '/register',
    tokens: [[0,"register"]],
    types: placeholder as Registry['registration.create']['types'],
  },
  'registration.store': {
    methods: ["POST"],
    pattern: '/register',
    tokens: [[0,"register"]],
    types: placeholder as Registry['registration.store']['types'],
  },
  'email_verification.link': {
    methods: ["GET","HEAD"],
    pattern: '/verify-email/link',
    tokens: [[0,"verify-email"],[0,"link"]],
    types: placeholder as Registry['email_verification.link']['types'],
  },
  'email_verification.confirm': {
    methods: ["GET","HEAD"],
    pattern: '/verify-email/confirm',
    tokens: [[0,"verify-email"],[0,"confirm"]],
    types: placeholder as Registry['email_verification.confirm']['types'],
  },
  'password_reset.create': {
    methods: ["GET","HEAD"],
    pattern: '/forgot-password',
    tokens: [[0,"forgot-password"]],
    types: placeholder as Registry['password_reset.create']['types'],
  },
  'password_reset.store': {
    methods: ["POST"],
    pattern: '/forgot-password',
    tokens: [[0,"forgot-password"]],
    types: placeholder as Registry['password_reset.store']['types'],
  },
  'password_reset.link': {
    methods: ["GET","HEAD"],
    pattern: '/reset-password/link',
    tokens: [[0,"reset-password"],[0,"link"]],
    types: placeholder as Registry['password_reset.link']['types'],
  },
  'password_reset.edit': {
    methods: ["GET","HEAD"],
    pattern: '/reset-password',
    tokens: [[0,"reset-password"]],
    types: placeholder as Registry['password_reset.edit']['types'],
  },
  'password_reset.update': {
    methods: ["POST"],
    pattern: '/reset-password',
    tokens: [[0,"reset-password"]],
    types: placeholder as Registry['password_reset.update']['types'],
  },
  'legal.terms': {
    methods: ["GET","HEAD"],
    pattern: '/terms',
    tokens: [[0,"terms"]],
    types: placeholder as Registry['legal.terms']['types'],
  },
  'legal.privacy': {
    methods: ["GET","HEAD"],
    pattern: '/privacy',
    tokens: [[0,"privacy"]],
    types: placeholder as Registry['legal.privacy']['types'],
  },
  'own_login.deleted': {
    methods: ["GET","HEAD"],
    pattern: '/account/deleted',
    tokens: [[0,"account"],[0,"deleted"]],
    types: placeholder as Registry['own_login.deleted']['types'],
  },
  'invitation_answers.link': {
    methods: ["GET","HEAD"],
    pattern: '/invitation/link',
    tokens: [[0,"invitation"],[0,"link"]],
    types: placeholder as Registry['invitation_answers.link']['types'],
  },
  'invitation_answers.show': {
    methods: ["GET","HEAD"],
    pattern: '/invitation',
    tokens: [[0,"invitation"]],
    types: placeholder as Registry['invitation_answers.show']['types'],
  },
  'email_verification.show': {
    methods: ["GET","HEAD"],
    pattern: '/verify-email',
    tokens: [[0,"verify-email"]],
    types: placeholder as Registry['email_verification.show']['types'],
  },
  'email_verification.resend': {
    methods: ["POST"],
    pattern: '/verify-email',
    tokens: [[0,"verify-email"]],
    types: placeholder as Registry['email_verification.resend']['types'],
  },
  'email_verification.verify': {
    methods: ["POST"],
    pattern: '/verify-email/confirm',
    tokens: [[0,"verify-email"],[0,"confirm"]],
    types: placeholder as Registry['email_verification.verify']['types'],
  },
  'session.destroy': {
    methods: ["POST"],
    pattern: '/logout',
    tokens: [[0,"logout"]],
    types: placeholder as Registry['session.destroy']['types'],
  },
  'own_login.show': {
    methods: ["GET","HEAD"],
    pattern: '/account',
    tokens: [[0,"account"]],
    types: placeholder as Registry['own_login.show']['types'],
  },
  'own_login.destroy': {
    methods: ["POST"],
    pattern: '/account/delete',
    tokens: [[0,"account"],[0,"delete"]],
    types: placeholder as Registry['own_login.destroy']['types'],
  },
  'households.create': {
    methods: ["GET","HEAD"],
    pattern: '/households/create',
    tokens: [[0,"households"],[0,"create"]],
    types: placeholder as Registry['households.create']['types'],
  },
  'households.store': {
    methods: ["POST"],
    pattern: '/households',
    tokens: [[0,"households"]],
    types: placeholder as Registry['households.store']['types'],
  },
  'households.open': {
    methods: ["POST"],
    pattern: '/households/:id/open',
    tokens: [[0,"households"],[1,"id"],[0,"open"]],
    types: placeholder as Registry['households.open']['types'],
  },
  'invitation_answers.accept': {
    methods: ["POST"],
    pattern: '/invitations/:id/accept',
    tokens: [[0,"invitations"],[1,"id"],[0,"accept"]],
    types: placeholder as Registry['invitation_answers.accept']['types'],
  },
  'invitation_answers.decline': {
    methods: ["POST"],
    pattern: '/invitations/:id/decline',
    tokens: [[0,"invitations"],[1,"id"],[0,"decline"]],
    types: placeholder as Registry['invitation_answers.decline']['types'],
  },
  'notifications.index': {
    methods: ["GET","HEAD"],
    pattern: '/notifications',
    tokens: [[0,"notifications"]],
    types: placeholder as Registry['notifications.index']['types'],
  },
  'notifications.mark_all_read': {
    methods: ["POST"],
    pattern: '/notifications/read',
    tokens: [[0,"notifications"],[0,"read"]],
    types: placeholder as Registry['notifications.mark_all_read']['types'],
  },
  'notifications.open': {
    methods: ["POST"],
    pattern: '/notifications/:id/open',
    tokens: [[0,"notifications"],[1,"id"],[0,"open"]],
    types: placeholder as Registry['notifications.open']['types'],
  },
  'notifications.mark_read': {
    methods: ["POST"],
    pattern: '/notifications/:id/read',
    tokens: [[0,"notifications"],[1,"id"],[0,"read"]],
    types: placeholder as Registry['notifications.mark_read']['types'],
  },
  'push.key': {
    methods: ["GET","HEAD"],
    pattern: '/push/key',
    tokens: [[0,"push"],[0,"key"]],
    types: placeholder as Registry['push.key']['types'],
  },
  'push.store': {
    methods: ["POST"],
    pattern: '/push/subscription',
    tokens: [[0,"push"],[0,"subscription"]],
    types: placeholder as Registry['push.store']['types'],
  },
  'push.destroy': {
    methods: ["DELETE"],
    pattern: '/push/subscription',
    tokens: [[0,"push"],[0,"subscription"]],
    types: placeholder as Registry['push.destroy']['types'],
  },
  'push.test': {
    methods: ["POST"],
    pattern: '/push/test',
    tokens: [[0,"push"],[0,"test"]],
    types: placeholder as Registry['push.test']['types'],
  },
  'entry_form.show': {
    methods: ["GET","HEAD"],
    pattern: '/entry-form',
    tokens: [[0,"entry-form"]],
    types: placeholder as Registry['entry_form.show']['types'],
  },
  'dashboard': {
    methods: ["GET","HEAD"],
    pattern: '/dashboard',
    tokens: [[0,"dashboard"]],
    types: placeholder as Registry['dashboard']['types'],
  },
  'reports.index': {
    methods: ["GET","HEAD"],
    pattern: '/reports',
    tokens: [[0,"reports"]],
    types: placeholder as Registry['reports.index']['types'],
  },
  'households.show': {
    methods: ["GET","HEAD"],
    pattern: '/household',
    tokens: [[0,"household"]],
    types: placeholder as Registry['households.show']['types'],
  },
  'households.destroy': {
    methods: ["POST"],
    pattern: '/household/delete',
    tokens: [[0,"household"],[0,"delete"]],
    types: placeholder as Registry['households.destroy']['types'],
  },
  'household_members.leave': {
    methods: ["POST"],
    pattern: '/household/leave',
    tokens: [[0,"household"],[0,"leave"]],
    types: placeholder as Registry['household_members.leave']['types'],
  },
  'household_members.remove': {
    methods: ["POST"],
    pattern: '/household/members/:id/remove',
    tokens: [[0,"household"],[0,"members"],[1,"id"],[0,"remove"]],
    types: placeholder as Registry['household_members.remove']['types'],
  },
  'household_members.pass_on': {
    methods: ["POST"],
    pattern: '/household/members/:id/pass-on',
    tokens: [[0,"household"],[0,"members"],[1,"id"],[0,"pass-on"]],
    types: placeholder as Registry['household_members.pass_on']['types'],
  },
  'invitations.store': {
    methods: ["POST"],
    pattern: '/invitations',
    tokens: [[0,"invitations"]],
    types: placeholder as Registry['invitations.store']['types'],
  },
  'invitations.resend': {
    methods: ["POST"],
    pattern: '/invitations/:id/resend',
    tokens: [[0,"invitations"],[1,"id"],[0,"resend"]],
    types: placeholder as Registry['invitations.resend']['types'],
  },
  'invitations.cancel': {
    methods: ["POST"],
    pattern: '/invitations/:id/cancel',
    tokens: [[0,"invitations"],[1,"id"],[0,"cancel"]],
    types: placeholder as Registry['invitations.cancel']['types'],
  },
  'transactions.index': {
    methods: ["GET","HEAD"],
    pattern: '/transactions',
    tokens: [[0,"transactions"]],
    types: placeholder as Registry['transactions.index']['types'],
  },
  'transactions.store': {
    methods: ["POST"],
    pattern: '/transactions',
    tokens: [[0,"transactions"]],
    types: placeholder as Registry['transactions.store']['types'],
  },
  'transactions.update': {
    methods: ["PUT"],
    pattern: '/transactions/:id',
    tokens: [[0,"transactions"],[1,"id"]],
    types: placeholder as Registry['transactions.update']['types'],
  },
  'transactions.destroy': {
    methods: ["DELETE"],
    pattern: '/transactions/:id',
    tokens: [[0,"transactions"],[1,"id"]],
    types: placeholder as Registry['transactions.destroy']['types'],
  },
  'attachments.show': {
    methods: ["GET","HEAD"],
    pattern: '/attachments/:id',
    tokens: [[0,"attachments"],[1,"id"]],
    types: placeholder as Registry['attachments.show']['types'],
  },
  'accounts.index': {
    methods: ["GET","HEAD"],
    pattern: '/accounts',
    tokens: [[0,"accounts"]],
    types: placeholder as Registry['accounts.index']['types'],
  },
  'accounts.store': {
    methods: ["POST"],
    pattern: '/accounts',
    tokens: [[0,"accounts"]],
    types: placeholder as Registry['accounts.store']['types'],
  },
  'accounts.update': {
    methods: ["PUT"],
    pattern: '/accounts/:id',
    tokens: [[0,"accounts"],[1,"id"]],
    types: placeholder as Registry['accounts.update']['types'],
  },
  'accounts.destroy': {
    methods: ["DELETE"],
    pattern: '/accounts/:id',
    tokens: [[0,"accounts"],[1,"id"]],
    types: placeholder as Registry['accounts.destroy']['types'],
  },
  'accounts.archive': {
    methods: ["POST"],
    pattern: '/accounts/:id/archive',
    tokens: [[0,"accounts"],[1,"id"],[0,"archive"]],
    types: placeholder as Registry['accounts.archive']['types'],
  },
  'accounts.restore': {
    methods: ["POST"],
    pattern: '/accounts/:id/restore',
    tokens: [[0,"accounts"],[1,"id"],[0,"restore"]],
    types: placeholder as Registry['accounts.restore']['types'],
  },
  'accounts.update_access': {
    methods: ["PUT"],
    pattern: '/accounts/:id/access',
    tokens: [[0,"accounts"],[1,"id"],[0,"access"]],
    types: placeholder as Registry['accounts.update_access']['types'],
  },
  'accounts.count': {
    methods: ["POST"],
    pattern: '/accounts/:id/count',
    tokens: [[0,"accounts"],[1,"id"],[0,"count"]],
    types: placeholder as Registry['accounts.count']['types'],
  },
  'scheduled.index': {
    methods: ["GET","HEAD"],
    pattern: '/scheduled',
    tokens: [[0,"scheduled"]],
    types: placeholder as Registry['scheduled.index']['types'],
  },
  'scheduled.store': {
    methods: ["POST"],
    pattern: '/scheduled',
    tokens: [[0,"scheduled"]],
    types: placeholder as Registry['scheduled.store']['types'],
  },
  'scheduled.update': {
    methods: ["PUT"],
    pattern: '/scheduled/:id',
    tokens: [[0,"scheduled"],[1,"id"]],
    types: placeholder as Registry['scheduled.update']['types'],
  },
  'scheduled.destroy': {
    methods: ["DELETE"],
    pattern: '/scheduled/:id',
    tokens: [[0,"scheduled"],[1,"id"]],
    types: placeholder as Registry['scheduled.destroy']['types'],
  },
  'scheduled.pay': {
    methods: ["POST"],
    pattern: '/scheduled/:id/pay',
    tokens: [[0,"scheduled"],[1,"id"],[0,"pay"]],
    types: placeholder as Registry['scheduled.pay']['types'],
  },
  'loans.index': {
    methods: ["GET","HEAD"],
    pattern: '/loans',
    tokens: [[0,"loans"]],
    types: placeholder as Registry['loans.index']['types'],
  },
  'loans.store': {
    methods: ["POST"],
    pattern: '/loans',
    tokens: [[0,"loans"]],
    types: placeholder as Registry['loans.store']['types'],
  },
  'loans.show': {
    methods: ["GET","HEAD"],
    pattern: '/loans/:id',
    tokens: [[0,"loans"],[1,"id"]],
    types: placeholder as Registry['loans.show']['types'],
  },
  'loans.update': {
    methods: ["PUT"],
    pattern: '/loans/:id',
    tokens: [[0,"loans"],[1,"id"]],
    types: placeholder as Registry['loans.update']['types'],
  },
  'loans.update_sharing': {
    methods: ["PUT"],
    pattern: '/loans/:id/sharing',
    tokens: [[0,"loans"],[1,"id"],[0,"sharing"]],
    types: placeholder as Registry['loans.update_sharing']['types'],
  },
  'loans.destroy': {
    methods: ["DELETE"],
    pattern: '/loans/:id',
    tokens: [[0,"loans"],[1,"id"]],
    types: placeholder as Registry['loans.destroy']['types'],
  },
  'loans.store_repayment': {
    methods: ["POST"],
    pattern: '/loans/:id/repayments',
    tokens: [[0,"loans"],[1,"id"],[0,"repayments"]],
    types: placeholder as Registry['loans.store_repayment']['types'],
  },
  'loans.update_repayment': {
    methods: ["PUT"],
    pattern: '/loans/:id/repayments/:entryId',
    tokens: [[0,"loans"],[1,"id"],[0,"repayments"],[1,"entryId"]],
    types: placeholder as Registry['loans.update_repayment']['types'],
  },
  'loans.destroy_repayment': {
    methods: ["DELETE"],
    pattern: '/loans/:id/repayments/:entryId',
    tokens: [[0,"loans"],[1,"id"],[0,"repayments"],[1,"entryId"]],
    types: placeholder as Registry['loans.destroy_repayment']['types'],
  },
  'budgets.index': {
    methods: ["GET","HEAD"],
    pattern: '/budgets',
    tokens: [[0,"budgets"]],
    types: placeholder as Registry['budgets.index']['types'],
  },
  'budgets.update_limit': {
    methods: ["PUT"],
    pattern: '/budgets/categories/:id/limit',
    tokens: [[0,"budgets"],[0,"categories"],[1,"id"],[0,"limit"]],
    types: placeholder as Registry['budgets.update_limit']['types'],
  },
  'budgets.remove_usual_limit': {
    methods: ["DELETE"],
    pattern: '/budgets/categories/:id/default',
    tokens: [[0,"budgets"],[0,"categories"],[1,"id"],[0,"default"]],
    types: placeholder as Registry['budgets.remove_usual_limit']['types'],
  },
  'budgets.no_limit_this_month': {
    methods: ["POST"],
    pattern: '/budgets/categories/:id/months/:month/none',
    tokens: [[0,"budgets"],[0,"categories"],[1,"id"],[0,"months"],[1,"month"],[0,"none"]],
    types: placeholder as Registry['budgets.no_limit_this_month']['types'],
  },
  'budgets.use_usual_limit': {
    methods: ["DELETE"],
    pattern: '/budgets/categories/:id/months/:month',
    tokens: [[0,"budgets"],[0,"categories"],[1,"id"],[0,"months"],[1,"month"]],
    types: placeholder as Registry['budgets.use_usual_limit']['types'],
  },
  'budgets.update_savings': {
    methods: ["PUT"],
    pattern: '/budgets/savings',
    tokens: [[0,"budgets"],[0,"savings"]],
    types: placeholder as Registry['budgets.update_savings']['types'],
  },
  'budgets.remove_savings': {
    methods: ["DELETE"],
    pattern: '/budgets/savings',
    tokens: [[0,"budgets"],[0,"savings"]],
    types: placeholder as Registry['budgets.remove_savings']['types'],
  },
  'categories.index': {
    methods: ["GET","HEAD"],
    pattern: '/categories',
    tokens: [[0,"categories"]],
    types: placeholder as Registry['categories.index']['types'],
  },
  'categories.store': {
    methods: ["POST"],
    pattern: '/categories',
    tokens: [[0,"categories"]],
    types: placeholder as Registry['categories.store']['types'],
  },
  'categories.starter': {
    methods: ["POST"],
    pattern: '/categories/starter',
    tokens: [[0,"categories"],[0,"starter"]],
    types: placeholder as Registry['categories.starter']['types'],
  },
  'categories.update': {
    methods: ["PUT"],
    pattern: '/categories/:id',
    tokens: [[0,"categories"],[1,"id"]],
    types: placeholder as Registry['categories.update']['types'],
  },
  'categories.destroy': {
    methods: ["DELETE"],
    pattern: '/categories/:id',
    tokens: [[0,"categories"],[1,"id"]],
    types: placeholder as Registry['categories.destroy']['types'],
  },
  'categories.archive': {
    methods: ["POST"],
    pattern: '/categories/:id/archive',
    tokens: [[0,"categories"],[1,"id"],[0,"archive"]],
    types: placeholder as Registry['categories.archive']['types'],
  },
  'categories.restore': {
    methods: ["POST"],
    pattern: '/categories/:id/restore',
    tokens: [[0,"categories"],[1,"id"],[0,"restore"]],
    types: placeholder as Registry['categories.restore']['types'],
  },
  'event_stream': {
    methods: ["GET","HEAD"],
    pattern: '/__transmit/events',
    tokens: [[0,"__transmit"],[0,"events"]],
    types: placeholder as Registry['event_stream']['types'],
  },
  'subscribe': {
    methods: ["POST"],
    pattern: '/__transmit/subscribe',
    tokens: [[0,"__transmit"],[0,"subscribe"]],
    types: placeholder as Registry['subscribe']['types'],
  },
  'unsubscribe': {
    methods: ["POST"],
    pattern: '/__transmit/unsubscribe',
    tokens: [[0,"__transmit"],[0,"unsubscribe"]],
    types: placeholder as Registry['unsubscribe']['types'],
  },
} as const satisfies Record<string, AdonisEndpoint>

export { routes }

export const registry = {
  routes,
  $tree: {} as ApiDefinition,
}

declare module '@tuyau/core/types' {
  export interface UserRegistry {
    routes: typeof routes
    $tree: ApiDefinition
  }
}
