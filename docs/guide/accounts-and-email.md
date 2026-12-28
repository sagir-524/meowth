# Accounts, sign-in and email

## Accounts and sign-in

Anyone can register at `/register` (`registerUser`), and then has to confirm their email address (see below). Accounts can also be made on the server, where passwords are only typed at hidden prompts (never add them as arguments or flags). Those count as confirmed, since whoever runs the server vouches for them:

- `node ace user:create` — prompts for full name, email and password. The person has no household until they create one in the app
- `node ace db:seed` — creates the people listed in `database/seeders/user_seeder.ts` who have no account yet, prompting for each password, and puts those without a household in one, "Home"
- `node ace user:reset-password` — prompts for the email and a new password, signs that person out everywhere and stops web push to their devices
- In a production build, run them from `build/` as `node ace.js user:create`, with the same environment variables as the server

The logic is in `app/services/user_accounts.ts`. Emails are stored in lower case. Passwords are 8 to 32 characters with no space at either end (the web forms trim input).

**Remember me** uses the session guard's tokens (`remember_me_tokens` table, 30 days). Logging out deletes that device's token. A password reset deletes all of the person's tokens and destroys their sessions, which are found by session tag. `silent_auth_middleware.ts` also signs out any session that was started with another password (`isCurrentSession`), so one that was missed is no way in: **sign people in only with `signIn(ctx, user)` from `app/services/sign_in.ts`**. It starts the session under a new id, tags it, notes which password it was started with and calls `recogniseDevice`; `silent_auth_middleware.ts` does the rest of that for "Remember me" with `settleSession`. It gives the route to go on to: `returnAfterSignIn(ctx, route)` sets one for the next sign-in in this browser. Only the server names it, as a member of `ReturnRoute`, never a request.

**Rate limiting** (`@adonisjs/limiter`, `app/services/login_throttle.ts`): only failed logins count, 5 per 15 minutes per email and address and 20 per address, where an IPv6 `/64` is one address (`clientNetwork`). Resetting a password through the mail clears the first of these for that email and address (`forgetFailedLogins`). `LIMITER_STORE` is `redis`, or `memory` in tests. The address comes from `request.ip()`, so behind a proxy that is not on the same machine list it in `TRUST_PROXY` (`http.trustProxy`, `loopback` by default). Never let `true` or a number of hops through: visitors could then write their own address.

Other limits use `countTowards` (`app/services/rate_limits.ts`), which counts before the work is done, so parallel requests cannot get past them, and takes an IPv6 `/64` for one address. Registrations: 10 an hour per address, taken emails included. Verification mails: 3 an hour and 10 a day per person, 20 an hour per address. Turn `E_TOO_MANY_REQUESTS` into `formError(... waitFor(error))`, which the pages show with `components/auth/form_alert.vue`.

## Email and confirmed addresses

- `users.email_verified_at` is null until a person proves that the address is theirs. Until then `verified_email_middleware.ts` keeps them out of **every route** but those in `OPEN_TO_UNVERIFIED`: a redirect to `/verify-email`, or a 403 for scripts and live requests. It runs for all routes, so a new one is closed without doing anything. `createHousehold` and `joinHousehold` refuse them too, and the shared props have nothing but `user`. If an address can ever be changed, clear the column with it.
- Set `email_verified_at` for a person only through `confirming` (`app/services/confirmed_address.ts`), a transaction that afterwards tells them of the invitations that wait for them. `createUser`, on the server, leaves that to the worker's sweep.
- `app/services/email_tokens.ts` makes and uses the tokens in links. A person has one per purpose (`verify_email` or `reset_password`), so a new one ends the older. The table has only its SHA-256 hash and the address it was sent to. `useToken` locks the person, so it works once; call it in the transaction of what it allows.
- **A link never shows a page at the address with the token**, and never changes anything, as mail scanners open links. `GET /verify-email/link?token=` puts the hash in the session and redirects to a page with a button. Such a route must stay outside `middleware.auth()`, which would carry the query on to `/login` and into the session, and must redirect with `withQs(false)`. Name the parameter `token`: `visibleUrl` hides that in the request log.
- Confirming needs to be signed in as the person the token belongs to. Otherwise the owner of an address could make the account of a stranger who registered with it trusted. The link of an open invitation proves its address too, under the same condition: on registering with that address, or on answering while signed in with it, never on opening it.
- **Forgotten password** (`app/services/password_reset.ts`, `/forgot-password` and `/reset-password`): the answer must not tell whether an address has an account. Only the limits are waited for (3 links an hour and 10 a day per typed address, 20 an hour per network, and 20 attempts to set a password); the account is looked up after the response is out, a random moment of up to 2 seconds later (`afterAnswer` in `app/services/after_answer.ts`; use it for whatever must not show in the time an answer takes). The link works for 1 hour. These pages are open signed in or out, and to the unverified. Setting the password also confirms the address, ends all of the person's tokens and signs them out everywhere, and does not sign them in. `user:reset-password` ends older reset links but confirms nothing. Any change of a password goes through `changePassword` and then `endSessions` (`user_accounts.ts`). Tests await `resetLinksSettled()`, which `resetMails` in `tests/helpers/mail.ts` does.
- Send mails with `sendMail` (`app/services/mails.ts`). It is not waited for, never throws and does not try again, so offer sending again (the OneSignal transport does try again, below). It logs a failure without the error's text, which can have the address in it.
- A mail is a class in `app/mails/` with an HTML and a text view in `resources/views/emails/`. Text views end in `_text.edge`, so that prettier skips them, and need `{{{ }}}` for what HTML would escape. Links come from `appUrl` (`APP_URL`), never from the request. Leave out what people typed, such as names: mail programs make links of plain text.
- `MAIL_DRIVER` chooses how mail leaves: `smtp` (the default) or `onesignal` (`config/mail.ts`). `MAIL_FROM_ADDRESS` is required in production with both and has a local default elsewhere.
- With `smtp`, `SMTP_HOST` and `SMTP_PORT` are required in production and default to Mailpit elsewhere. In production mail is only sent encrypted, unless `SMTP_TLS=none`.
- With `onesignal`, `ONESIGNAL_APP_ID` and `ONESIGNAL_API_KEY` are required everywhere. It is for email only; web push does not use it.

### OneSignal

`app/services/onesignal_transport.ts` posts each mail to OneSignal's email API. Mail classes and views do not know which transport is used.

- Only the HTML view is sent: the API has no field for plain text or headers, so `Auto-Submitted` is lost too. **The HTML view must say all that the text view says.** Copies, attachments and mails without HTML are refused.
- Click tracking is off for every mail: tracked links go through another address, with their token.
- A mail about the person's own account (confirming an address, resetting a password) calls `includeUnsubscribed(this.message)` in `prepare`, so that unsubscribing cannot lock them out. **Never for a mail to someone who did not ask for it**, such as an invitation. A mail that says nothing stays away from those who unsubscribed.
- Up to 3 tries for no answer, 429 and 503, with one `idempotency_key`, so that the mail is sent once. All end within 14 seconds; a `Retry-After` that ends later ends the tries. An answer with an empty `id` or with invalid addresses is a failure. Redirects are not followed.
- What the transport throws has a code and the HTTP status, never OneSignal's text or the error that caused it, which can have the address in them. Keep it so.
- The API address is fixed in code (`ONESIGNAL_URL`). Only tests give the transport another one, so no setting can send the key and the links elsewhere.
- Tests fix `MAIL_DRIVER` to `smtp` (`tests/suite_env.ts`) and use the package's fake (`tests/bootstrap.ts`; never restore it) through `tests/helpers/mail.ts`. Await `mailsSettled()` before a test ends. `createPerson` gives a confirmed address, unless `emailVerifiedAt` is null.
