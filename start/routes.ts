/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import { middleware } from '#start/kernel'
import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'

router
  .get('/', ({ auth, response }) => {
    return response.redirect().toRoute(auth.user ? 'dashboard' : 'session.create')
  })
  .as('home')

// Asked for by screens themselves, so refused without the "Remember me" sign-in
router.get('notifications/unread', [controllers.Notifications, 'unread']).use(middleware.liveAuth())

router
  .group(() => {
    router.get('login', [controllers.Session, 'create'])
    router.post('login', [controllers.Session, 'store'])
    router.get('register', [controllers.Registration, 'create'])
    router.post('register', [controllers.Registration, 'store'])
  })
  .use(middleware.guest())

// The link in the mail, and the page it leads to, which asks to sign in by itself
router.get('verify-email/link', [controllers.EmailVerification, 'link'])
router.get('verify-email/confirm', [controllers.EmailVerification, 'confirm'])

// A forgotten password, for anyone: signed in or not, confirmed or not
router.get('forgot-password', [controllers.PasswordReset, 'create'])
router.post('forgot-password', [controllers.PasswordReset, 'store'])
router.get('reset-password/link', [controllers.PasswordReset, 'link'])
router.get('reset-password', [controllers.PasswordReset, 'edit'])
router.post('reset-password', [controllers.PasswordReset, 'update'])

// The terms and the privacy page, for anyone: signed in or not, confirmed or not
router.get('terms', [controllers.Legal, 'terms'])
router.get('privacy', [controllers.Legal, 'privacy'])

// Says that a login was deleted, to whoever has just done that
router.get('account/deleted', [controllers.OwnLogin, 'deleted'])

// The link of an invitation, and the page it leads to, for anyone who has it
router.get('invitation/link', [controllers.InvitationAnswers, 'link'])
router.get('invitation', [controllers.InvitationAnswers, 'show'])

// Someone who has not confirmed their address can use these, those above, the
// answers to an invitation, logout and deleting their login, and no other route of the app (verified_email_middleware.ts)
router
  .group(() => {
    router.get('verify-email', [controllers.EmailVerification, 'show'])
    router.post('verify-email', [controllers.EmailVerification, 'resend'])
    router.post('verify-email/confirm', [controllers.EmailVerification, 'verify'])
  })
  .use(middleware.auth())

// For anyone signed in, also without a household
router
  .group(() => {
    router.post('logout', [controllers.Session, 'destroy'])
    router.get('account', [controllers.OwnLogin, 'show'])
    router.post('account/delete', [controllers.OwnLogin, 'destroy'])

    router.get('households/create', [controllers.Households, 'create'])
    router.post('households', [controllers.Households, 'store'])
    router
      .post('households/:id/open', [controllers.Households, 'open'])
      .where('id', router.matchers.number())

    router
      .post('invitations/:id/accept', [controllers.InvitationAnswers, 'accept'])
      .where('id', router.matchers.number())
    router
      .post('invitations/:id/decline', [controllers.InvitationAnswers, 'decline'])
      .where('id', router.matchers.number())

    router.get('notifications', [controllers.Notifications, 'index'])
    router.post('notifications/read', [controllers.Notifications, 'markAllRead'])
    router
      .post('notifications/:id/open', [controllers.Notifications, 'open'])
      .where('id', router.matchers.number())
    router
      .post('notifications/:id/read', [controllers.Notifications, 'markRead'])
      .where('id', router.matchers.number())

    router.get('push/key', [controllers.Push, 'key'])
    router.post('push/subscription', [controllers.Push, 'store'])
    router.delete('push/subscription', [controllers.Push, 'destroy'])
    router.post('push/test', [controllers.Push, 'test'])
  })
  .use(middleware.auth())

// What a form on a page offers, so it is about the household of that page
router
  .get('entry-form', [controllers.EntryForm, 'show'])
  .use([middleware.auth(), middleware.household({ ofPage: true })])

// Household data. A new screen or action on it belongs here.
router
  .group(() => {
    router.get('dashboard', [controllers.Dashboard, 'index']).as('dashboard')
    router.get('reports', [controllers.Reports, 'index'])

    router.get('household', [controllers.Households, 'show'])
    router.post('household/delete', [controllers.Households, 'destroy'])
    router.post('household/leave', [controllers.HouseholdMembers, 'leave'])
    router
      .post('household/members/:id/remove', [controllers.HouseholdMembers, 'remove'])
      .where('id', router.matchers.number())
    router
      .post('household/members/:id/pass-on', [controllers.HouseholdMembers, 'passOn'])
      .where('id', router.matchers.number())
    router.post('invitations', [controllers.Invitations, 'store'])
    router
      .post('invitations/:id/resend', [controllers.Invitations, 'resend'])
      .where('id', router.matchers.number())
    router
      .post('invitations/:id/cancel', [controllers.Invitations, 'cancel'])
      .where('id', router.matchers.number())

    router.get('transactions', [controllers.Transactions, 'index'])
    router.post('transactions', [controllers.Transactions, 'store']).use(middleware.entryUploads())
    router
      .put('transactions/:id', [controllers.Transactions, 'update'])
      .where('id', router.matchers.number())
      .use(middleware.entryUploads())
    router
      .delete('transactions/:id', [controllers.Transactions, 'destroy'])
      .where('id', router.matchers.number())

    router
      .get('attachments/:id', [controllers.Attachments, 'show'])
      .where('id', router.matchers.number())

    router.get('accounts', [controllers.Accounts, 'index'])
    router.post('accounts', [controllers.Accounts, 'store'])
    router
      .put('accounts/:id', [controllers.Accounts, 'update'])
      .where('id', router.matchers.number())
    router
      .delete('accounts/:id', [controllers.Accounts, 'destroy'])
      .where('id', router.matchers.number())
    router
      .post('accounts/:id/archive', [controllers.Accounts, 'archive'])
      .where('id', router.matchers.number())
    router
      .post('accounts/:id/restore', [controllers.Accounts, 'restore'])
      .where('id', router.matchers.number())
    router
      .put('accounts/:id/access', [controllers.Accounts, 'updateAccess'])
      .where('id', router.matchers.number())
    router
      .post('accounts/:id/count', [controllers.Accounts, 'count'])
      .where('id', router.matchers.number())

    router.get('scheduled', [controllers.Scheduled, 'index'])
    router.post('scheduled', [controllers.Scheduled, 'store'])
    router
      .put('scheduled/:id', [controllers.Scheduled, 'update'])
      .where('id', router.matchers.number())
    router
      .delete('scheduled/:id', [controllers.Scheduled, 'destroy'])
      .where('id', router.matchers.number())
    router
      .post('scheduled/:id/pay', [controllers.Scheduled, 'pay'])
      .where('id', router.matchers.number())

    router.get('loans', [controllers.Loans, 'index'])
    router.post('loans', [controllers.Loans, 'store']).use(middleware.entryUploads())
    router.get('loans/:id', [controllers.Loans, 'show']).where('id', router.matchers.number())
    router
      .put('loans/:id', [controllers.Loans, 'update'])
      .where('id', router.matchers.number())
      .use(middleware.entryUploads())
    router
      .put('loans/:id/sharing', [controllers.Loans, 'updateSharing'])
      .where('id', router.matchers.number())
    router.delete('loans/:id', [controllers.Loans, 'destroy']).where('id', router.matchers.number())
    router
      .post('loans/:id/repayments', [controllers.Loans, 'storeRepayment'])
      .where('id', router.matchers.number())
      .use(middleware.entryUploads())
    router
      .put('loans/:id/repayments/:entryId', [controllers.Loans, 'updateRepayment'])
      .where('id', router.matchers.number())
      .where('entryId', router.matchers.number())
      .use(middleware.entryUploads())
    router
      .delete('loans/:id/repayments/:entryId', [controllers.Loans, 'destroyRepayment'])
      .where('id', router.matchers.number())
      .where('entryId', router.matchers.number())

    router.get('budgets', [controllers.Budgets, 'index'])
    router
      .put('budgets/categories/:id/limit', [controllers.Budgets, 'updateLimit'])
      .where('id', router.matchers.number())
    router
      .delete('budgets/categories/:id/default', [controllers.Budgets, 'removeUsualLimit'])
      .where('id', router.matchers.number())
    router
      .post('budgets/categories/:id/months/:month/none', [controllers.Budgets, 'noLimitThisMonth'])
      .where('id', router.matchers.number())
    router
      .delete('budgets/categories/:id/months/:month', [controllers.Budgets, 'useUsualLimit'])
      .where('id', router.matchers.number())
    router.put('budgets/savings', [controllers.Budgets, 'updateSavings'])
    router.delete('budgets/savings', [controllers.Budgets, 'removeSavings'])

    router.get('categories', [controllers.Categories, 'index'])
    router.post('categories', [controllers.Categories, 'store'])
    router.post('categories/starter', [controllers.Categories, 'starter'])
    router
      .put('categories/:id', [controllers.Categories, 'update'])
      .where('id', router.matchers.number())
    router
      .delete('categories/:id', [controllers.Categories, 'destroy'])
      .where('id', router.matchers.number())
    router
      .post('categories/:id/archive', [controllers.Categories, 'archive'])
      .where('id', router.matchers.number())
    router
      .post('categories/:id/restore', [controllers.Categories, 'restore'])
      .where('id', router.matchers.number())
  })
  .use([middleware.auth(), middleware.household()])
