# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Stack

AdonisJS 7 (TypeScript, ESM, Node >= 24) full-stack app with Inertia.js + Vue 3 on the frontend, Lucid ORM on PostgreSQL, Redis, VineJS validation, session-based auth (sessions stored in Redis), mail over SMTP (`@adonisjs/mail`), and Tuyau for typed routes on the client. Tests use Japa.

## Setup

```sh
npm install
cp .env.example .env && node ace generate:key
npm run services:up
node ace migration:run
npm run dev
```

PostgreSQL, Redis and Mailpit run in Docker (`compose.yaml`) on `127.0.0.1:5433`, `127.0.0.1:6380` and `127.0.0.1:1026`; the app runs on the host. Mailpit keeps every mail the app sends, to read at http://127.0.0.1:8026. Register in the app, or make an account with `node ace user:create`. Ports 5432 and 6379 belong to other software on this machine, so don't use or touch them. The test databases are created by `docker/postgres/init.sql`, which only runs when the data volume is empty.

## Commands

- `npm run services:up` / `npm run services:down` — start (and wait for health) or stop PostgreSQL, Redis and Mailpit; data volumes are kept
- `npm run dev` — dev server with HMR (`node ace serve --hmr`); hot-hook reloads controllers and middleware without a restart
- `npm run worker` — background jobs such as limit alerts and reminders; run it beside the dev server. It restarts when a file it uses changes. In production, run `node ace.js worker` from `build/` with the server's environment
- `npm run build` / `npm start` — production build into `build/`, then run `bin/server.js`
- `npm run lint` / `npm run format`
- `npm run typecheck` — runs `tsc` for the server **and** `vue-tsc` for `inertia/`; both must pass
- `npm test` — all suites, one after another
- `npm run test:unit` / `test:functional` / `test:browser` — one suite; these can run at the same time as each other. They don't regenerate `.adonisjs/`, so run `node ace test <suite>` after adding a controller, page or route
- Single test: `node ace test --files=tests/functional/foo.spec.ts` or `node ace test --tests="test title"`; add `--watch` to rerun on change
- `node ace migration:run` — runs migrations **and regenerates `database/schema.ts`**
- `node ace make:<controller|model|migration|validator|...>` for scaffolding

Test suites (defined in `adonisrc.ts`): `tests/unit/`, `tests/functional/`, `tests/browser/` with `*.spec.ts` files. The runner migrates the DB in setup and starts the HTTP server for functional/browser suites. `.env.test` overrides env for tests, and `tests/suite_env.ts` gives each suite its own database (`meowth_test_<suite>`), ports, Redis key prefix, web push keys, mail settings and `APP_URL`. A run without exactly one suite name uses the functional suite's. Tests use the in-memory session store.

## Accounts and sign-in

Anyone can register at `/register` (`registerUser`), and then has to confirm their email address (see below). Accounts can also be made on the server, where passwords are only typed at hidden prompts (never add them as arguments or flags). Those count as confirmed, since whoever runs the server vouches for them:

- `node ace user:create` — prompts for full name, email and password. The person has no household until they create one in the app
- `node ace db:seed` — creates the people listed in `database/seeders/user_seeder.ts` who have no account yet, prompting for each password, and puts those without a household in one, "Home"
- `node ace user:reset-password` — prompts for the email and a new password, signs that person out everywhere and stops web push to their devices
- In a production build, run them from `build/` as `node ace.js user:create`, with the same environment variables as the server

The logic is in `app/services/user_accounts.ts`. Emails are stored in lower case. Passwords are 8 to 32 characters with no space at either end (the web forms trim input).

**Remember me** uses the session guard's tokens (`remember_me_tokens` table, 30 days). Logging out deletes that device's token. A password reset deletes all of the person's tokens and destroys their sessions, which are found by session tag. `silent_auth_middleware.ts` also signs out any session that was started with another password (`isCurrentSession`), so one that was missed is no way in: **sign people in only with `signIn(ctx, user)` from `app/services/sign_in.ts`**. It starts the session under a new id, tags it, notes which password it was started with and calls `recogniseDevice`; `silent_auth_middleware.ts` does the rest of that for "Remember me" with `settleSession`. It gives the route to go on to: `returnAfterSignIn(ctx, route)` sets one for the next sign-in in this browser. Only the server names it, as a member of `ReturnRoute`, never a request.

**Rate limiting** (`@adonisjs/limiter`, `app/services/login_throttle.ts`): only failed logins count, 5 per 15 minutes per email and address and 20 per address. Resetting a password through the mail clears the first of these for that email and address (`forgetFailedLogins`). `LIMITER_STORE` is `redis`, or `memory` in tests. The address comes from `request.ip()`, so behind a proxy that is not on the same machine set `http.trustProxy` in `config/app.ts`.

Other limits use `countTowards` (`app/services/rate_limits.ts`), which counts before the work is done, so parallel requests cannot get past them, and takes an IPv6 `/64` for one address. Registrations: 10 an hour per address, taken emails included. Verification mails: 3 an hour and 10 a day per person, 20 an hour per address. Turn `E_TOO_MANY_REQUESTS` into `formError(... waitFor(error))`, which the pages show with `components/auth/form_alert.vue`.

## Email and confirmed addresses

- `users.email_verified_at` is null until a person proves that the address is theirs. Until then `verified_email_middleware.ts` keeps them out of **every route** but those in `OPEN_TO_UNVERIFIED`: a redirect to `/verify-email`, or a 403 for scripts and live requests. It runs for all routes, so a new one is closed without doing anything. `createHousehold` and `joinHousehold` refuse them too, and the shared props have nothing but `user`. If an address can ever be changed, clear the column with it.
- Set `email_verified_at` for a person only through `confirming` (`app/services/confirmed_address.ts`), a transaction that afterwards tells them of the invitations that wait for them. `createUser`, on the server, leaves that to the worker's sweep.
- `app/services/email_tokens.ts` makes and uses the tokens in links. A person has one per purpose (`verify_email` or `reset_password`), so a new one ends the older. The table has only its SHA-256 hash and the address it was sent to. `useToken` locks the person, so it works once; call it in the transaction of what it allows.
- **A link never shows a page at the address with the token**, and never changes anything, as mail scanners open links. `GET /verify-email/link?token=` puts the hash in the session and redirects to a page with a button. Such a route must stay outside `middleware.auth()`, which would carry the query on to `/login` and into the session, and must redirect with `withQs(false)`. Name the parameter `token`: `visibleUrl` hides that in the request log.
- Confirming needs to be signed in as the person the token belongs to. Otherwise the owner of an address could make the account of a stranger who registered with it trusted. The link of an open invitation proves its address too, under the same condition: on registering with that address, or on answering while signed in with it, never on opening it.
- **Forgotten password** (`app/services/password_reset.ts`, `/forgot-password` and `/reset-password`): the answer must not tell whether an address has an account. Only the limits are waited for (3 links an hour and 10 a day per typed address, 20 an hour per network, and 20 attempts to set a password); the account is looked up after the response is out, a random moment of up to 2 seconds later (`afterAnswer` in `app/services/after_answer.ts`; use it for whatever must not show in the time an answer takes). The link works for 1 hour. These pages are open signed in or out, and to the unverified. Setting the password also confirms the address, ends all of the person's tokens and signs them out everywhere, and does not sign them in. `user:reset-password` ends older reset links but confirms nothing. Any change of a password goes through `changePassword` and then `endSessions` (`user_accounts.ts`). Tests await `resetLinksSettled()`, which `resetMails` in `tests/helpers/mail.ts` does.
- Send mails with `sendMail` (`app/services/mails.ts`). It is not waited for, never throws and does not retry, so offer sending again. It logs a failure without the error's text, which can have the address in it.
- A mail is a class in `app/mails/` with an HTML and a text view in `resources/views/emails/`. Text views end in `_text.edge`, so that prettier skips them, and need `{{{ }}}` for what HTML would escape. Links come from `appUrl` (`APP_URL`), never from the request. Leave out what people typed, such as names: mail programs make links of plain text.
- `SMTP_HOST`, `SMTP_PORT` and `MAIL_FROM_ADDRESS` are required in production and default to Mailpit elsewhere (`config/mail.ts`). In production mail is only sent encrypted, unless `SMTP_TLS=none`.
- Tests use the package's fake (`tests/bootstrap.ts`; never restore it) through `tests/helpers/mail.ts`. Await `mailsSettled()` before a test ends. `createPerson` gives a confirmed address, unless `emailVerifiedAt` is null.

## Households

A person can belong to several households and has one open (`users.current_household_id`), on all their devices. PostgreSQL makes sure that it is one of theirs. Entries, loans, scheduled costs, and categories with the limits on them, belong to a household. Accounts belong to a person, who uses them in all their households: the accounts of a household are those its members own (`memberIds` in `app/services/household_members.ts`). The savings target and Safe to spend are personal: they cover the person's own accounts in all their households. Limit alerts and reminders of costs go to the members of their household, and reminders of a card to everyone who can see its balance.

- `app/services/households.ts` is the only place that creates, joins and opens households; it throws `HouseholdError` with a `field`. Creating or joining opens the household, a new one gets its built-in categories, and a person's first one gives them their cash account. Both take `{ client }` and lock the person's row first.
- Services about household data take a `Member` (`{ id, householdId }`), or only a `HouseholdRef` (`{ householdId }`) if no person matters. In a controller it is `memberOf(ctx)`, set by `middleware.household()`. To them, an id from another household does not exist: the same 404 or message as for a missing one. `cardBills` also takes `'all'`, which is only for the worker.
- In tests, `createCategory` and `createPerson` use one default household; `createOtherHousehold` makes another. Both come with the built-in categories.
- Routes with household data go in the group with that middleware in `start/routes.ts`. What must work for someone without a household (confirming an address, logout, notifications, push, live, creating and opening one, answering an invitation) stays outside, and a test lists those routes. On such pages the shared props `householdId` and `entryForm` are null, and the layout shows no menu and no "Add".
- **Every new route and table needs a case in the isolation test** (`tests/functional/isolation.spec.ts`), which fails without one. It sends the ids of another household to every route, and expects the same outcome as for an id that does not exist, none of its data in the answer and none of its rows changed.
  - A route: add one complete request that works to `CASES`, with every id in its path, query and body written as `id('bank')`, a name from `fillHousehold`. A new id field in a validator, or a new id in a query string, needs one as well (the test finds only the first by itself). A route that works signed out goes in `OPEN_ROUTES` with a reason.
  - A service that checks the household again, after its route has looked the id up: no request can show that, so add a call to `SERVICES` there.
  - A table: fill it in `fillHousehold` (`tests/helpers/full_household.ts`), through the services, with `text()` and `money()` for every text and amount.
- **A page belongs to the household it was opened in** (`householdId`). `inertia/lib/household.ts` sends that as `X-Household-Id` with every Inertia request, and the middleware refuses a change when it is missing or not the open one. A plain `fetch` that changes household data must send it too.
- After such a refusal, any other form error, or a partial reload, the page stays in its own household (`openMember`), so a second try is refused as well. So never make `householdId` an `always` prop.
- When a page of another household arrives, `useHouseholdChange` clears Inertia's history and prefetched pages and closes the entry form. That needs encrypted history, which only works over HTTPS and on localhost, so `inertia_middleware.ts` leaves it off elsewhere.
- In tests, `insertEntry` writes an entry without the ledger's checks and fills in its household and owners. `createPerson()` puts everyone in one household, without a cash account. Use `createOtherHousehold()` for a separate one, `createPerson({ household })` to add people to it, `memberFor(person)` for services, and `removePeople(...ids)` in tests that commit. `browser()` sends the household like a tab does (`visit.page.householdId`).

## Invitations

`app/services/invitations.ts` is the only place that invites (`invite`), sends again, cancels, answers (`answerInvitation`) and lists; it throws `InvitationError` with a `field`. Only the owner of a household (`households.owner_id`) invites and sees who is invited, on `/household`; other members see the members.

- An invitation is for an email address. **Nothing may tell the inviter whether it has an account**, before it is answered, or that others invited it too. So `invite` never looks the address up in `users`: it compares it with the members of the household, and does the same for every address. What differs goes into `afterAnswer`, as the mail does.
- `outcome` is null until it is accepted, declined or cancelled. Being too old is not stored (`statusOf`). One row per household and address can have no outcome, so inviting again renews one that is too old. Sending again replaces the hash and starts the 7 days again. A new row is made after an answer or a cancellation, and the list shows the latest of each address.
- **To answer, the person's own address must be the invited one, and be confirmed or have the hash of the link**, which then confirms it. To anyone else the invitation does not exist. The same answer again changes nothing, another is refused. The answer goes by the invitation's id, not by the latest link in the session.
- The link works like the one that confirms an address: `GET /invitation/link` keeps the hash (`app/services/invitation_links.ts`), which stays through signing in, registering and logging out, and `/invitation` has the buttons. Without the link, confirmed people answer on `/households/create` and `/household` (`received_invitations.vue`).
- Lock order: the person, the invitation, then what joining adds. Inviting, sending again and cancelling lock only the invitation, and must never lock a person after it. An answer also locks the inviter's row, by saving their notification, so it takes the lower id of the two people first.
- Limits: 3 a day per inviter and address, 10 an hour and 30 a day per inviter, 20 a day per household, 30 an hour per network. The inviter is told about these. One address gets 5 mails a day and 10 a week from everyone together; beyond that the mail is left out and only logged, so the screens never promise that a mail was sent.
- The mail has no household or inviter name in it, as those could carry a link or a message to strangers. It has the inviter's confirmed address, or "Someone" if that is an unusual one (`plainAddress`). The page of the link shows the names.
- **Notifications** (`app/services/invitation_alerts.ts`): `notifyInvited(id)` tells the invited person if a confirmed account uses the address. It runs after the answer, like the mail, never in the transaction that invites, or the time that takes would tell who has an account. It can run at any time and twice at once: a unique index allows one `invited` per invitation, so sending again or renewing adds none, and the old one can be answered again. The worker's sweep finds the open invitations that nobody was told of.
- One person is told of 5 invitations a day and 10 a week, from everyone together. The others wait for the sweep, and are on `/household` and `/households/create` meanwhile. This is only logged.
- `invite_accepted` and `invite_declined` go to whoever invited, saved in the transaction of the answer. A decline has the address only, not the person's name. Answering also marks the person's own `invited` as read.
- The list reads how an invitation stands from the invitation, not from the notification. It has Accept and Decline while it is open, and its status after that. An open list does not change when the owner cancels; the click then says so.
- Tests await `invitationsSettled()` (`tests/helpers/invitations.ts`) before their rollback.

## Money, dates and the ledger

**Money** is whole paisa in a JavaScript number. `app/services/pg_types.ts` (set in `config/database.ts`) makes every `bigint` and `numeric` value, including `SUM` and `COUNT` in raw queries, a safe integer, and throws if it is not one. So cast fractions such as `AVG` to `float8`. Use `parseTaka` and `formatTaka` from `app/services/money.ts` for text. Both sides can import it as `#services/money`, so keep it free of server imports.

**Dates** without a time are `YYYY-MM-DD` strings in models and queries, not `DateTime`, and months are `YYYY-MM`. Get "today" and "this month" (Asia/Dhaka) and month ranges from `app/services/dates.ts`, never from `DateTime.now()`.

**An entry stays in the household it was made in.** Its row has `household_id`, and `from_owner_id` and `to_owner_id`, the owners of its accounts. With those, PostgreSQL refuses a category of another household, and an account owner or creator who is not a member. `checkAccounts` returns the owners: save them whenever you save the accounts. A balance counts the entries of **all** households, while lists, totals and reports count one.

**Ledger**: a `transactions` row has a positive `amount` that leaves `from_account_id` and arrives in `to_account_id`, so a balance is `opening_balance + sum(to) - sum(from)`. Database checks enforce the shapes:

- `expense`: from and an expense category; `income`: to and an income category
- `transfer`: two different accounts, no category
- `loan`: exactly one account, whose side gives the direction, no category, and a `loan_id` and `loan_part` (other types have neither)

A card's debt is a negative balance, and a positive one is overpaid: extra credit that raises what is available, but not the money totals or Safe to spend. Accounts, categories and users with entries cannot be deleted, so set `archived_at` on accounts and categories. Find built-in categories by household and `system_key`, not by name: each household has its own three (`addBuiltInCategories`). The database does not limit categories to two levels, so services must. Archived rows are left out of the unique name checks, so restoring one can fail.

**Personal costs**: an expense, and a scheduled cost, is the household's unless `personal_for_id` names the member it was for, who may differ from the payer. PostgreSQL refuses a non-member, and any entry but an expense with one. No extra right is needed. `personalForId` is optional in `createEntry`, `updateEntry` and the scheduled cost inputs: left out, a new row is the household's and a changed one **keeps what it has**; null makes it the household's. Another type clears it. `markPaid` copies the plan's person, and later changes to the plan leave recorded expenses alone. Cash count shortfalls are household costs. Personal costs count in limits, totals and reports like any other. `entriesQuery` and `listScheduledItems` load `personalFor`, which the transformers send as `{ id, name }` or null; so does a cost in `upcoming`. Screens word it with `usePersonalLabel` ("Personal · You"), and give household costs no label.

`components/transactions/cost_for.vue` is the choice in the entry and scheduled cost forms: null is the household, empty text "Personal" without a person. It is left out in a household of one, unless the cost is personal. The forms send `personalForId` for every expense: null for the household, and 0 without a person, which the validators refuse, so that it cannot become a household cost. In a multipart body (a form with files) null arrives as empty text, which the body parser makes null again. The pay form only says who the cost is for.

**Categories** (`app/services/categories.ts`) belong to a household, and names are unique within it. Every function takes the household first (`categoryOverview` a `Member`, as its `hasEntries` tells only of visible entries), and PostgreSQL refuses a parent from another one. They have two levels only: a subcategory has a parent of the same kind, and a parent has no parent. Every write locks the rows it touches `for update` in id order before checking the rules, so creating, moving or restoring a child always locks its parent. Archiving a parent archives its active children in the same transaction, and built-in categories can never be changed, archived or deleted. The starter set (`addStarterCategories`) runs under a PostgreSQL advisory lock per household and is refused once that household has any custom category.

Write entries only through `app/services/ledger.ts` (`createEntry`, `updateEntry`, `deleteEntry`, `countCash`), loan entries only through `app/services/loans.ts`, and read balances from `app/services/balances.ts`. Bad input throws `LedgerError` with a `field` and a message for people. Pass `{ client }` to join a larger transaction. Any new code that writes `transactions` rows must first lock the entry it changes, then the scheduled item it paid or the loan it belongs to (if any), then the affected accounts `for share` in id order, or a cash count can miss it. Amounts, including opening balances and limits, should not exceed `MAX_AMOUNT`. Do not allow archiving built-in categories.

New columns limited to a few values get a union type through `oneOf` in `database/schema_rules.ts`.

## Account access

Only the owner may use an account, until they give another member of a household rights on it **in that household**. `account_permissions` has a row for those: `can_view` ("See balance"), `can_spend` ("Add expenses") and `can_manage` ("Manage"). No row means no rights, so accounts start private. PostgreSQL refuses a row for the owner, for someone who is not a member and with nothing allowed, and removes it when either leaves the household.

- `app/services/account_access.ts` is the only place that decides: `accessTo(member, ids, client)` for writes, `onlyVisibleEntries` and `onlyVisibleLoans` for every query that reads entries or loans, `canSeeEntry` and `canSeeLoan` for one row, and `viewableAccountIds(member)` for `whereIn`. The conditions exist twice, as SQL and in code; `tests/unit/private_reads.spec.ts` compares the two. `setAccess` is for the owner only and throws `AccessError` with a `field`; `PUT /accounts/:id/access` saves all members at once with `setAccessOfAll`.
- Screens only offer what the server takes: `accountsToChoose` gives `canSpend` in the shared prop `entryForm`, `changeableEntries` gives each listed entry `canChange`, and `loanActions` says what can be done with a loan. Who was given what (`givenAccess`) is sent to the owner of the account only.
- **Ask it after the accounts are locked, in a query of its own.** `setAccess` locks the account `for update`, so a right that was taken away while a write waited no longer counts.
- **Visible entries** are every expense, those with a viewable account on either side, and those the person recorded. A loan is visible to whoever added it and to people who can view an account that one of its entries is on; one from before the app only to whoever added it. Whoever sees a loan sees all its repayments with their files.
- **What someone cannot see does not exist for them**: the same 404 or service message as for a missing id, on reads and writes. Services decide that with `checkIsThere` once the accounts are locked, before any other refusal.
- Private figures are left out on the server and sent as null, and pages say "Private". `hasHiddenAccounts` (dashboard, reports; archived accounts too) and `hiddenAccounts` (accounts page; a count of active ones) say that figures leave accounts out.
- An entry needs "Add expenses" on `accountInCharge`: the account the money leaves, or the receiving one if it leaves none (income, and loan money that arrives). So a transfer can go to any account of a member. Changing or deleting an entry, and adding or removing its files, needs it on the account it had, and moving it also on the new one. Who recorded it does not matter.
- Deleting a loan needs it on the accounts of all its entries. Any member can add, change and delete scheduled costs, but setting another account or paying from one needs it.
- Changing, archiving and restoring an account needs "Manage", and a cash count needs that and "See balance". Only the owner deletes it.
- **No message may tell what someone cannot see.** Without "See balance", the opening balance and credit limit are neither read nor changed, whatever is sent, with the same answer for every value: a refusal of only wrong ones would let people guess it. Check rights before anything that names an amount, and before those, refuse a hidden entry or loan as missing.
- In tests, give someone rights with `giveAccess(account, person, { spend: true })`. `createAccount` without a `userId` belongs to the first person, so another one needs it. `tests/unit/account_access.spec.ts` has the table of all actions: add new ones there.
- **Every signed-in route needs a case in the privacy test** (`tests/functional/privacy.spec.ts`, `PAGES` or `CHANGES`), which fails without one. It searches every answer for the amounts and names in `SECRETS` (`tests/helpers/private_household.ts`), so a new kind of private figure goes there.

## Account screens and shared form pieces

`app/services/accounts.ts` is the only place that creates, changes, archives, restores and deletes accounts; it throws `AccountError` with a `field`. Every account belongs to the person who added it (`user_id`, which a trigger keeps from changing), and its name is unique among that person's active accounts. Members of a household see each other's accounts, and any other gives a 404. What they may do with them is under Account access. `accountOverview(member)` gives null for a balance and card status without "See balance", and `hasEntries` only to the owner; its totals cover viewable accounts. The buttons follow those rights; "Access" (`access_form.vue`) and "Delete" are the owner's. A person can have several cash accounts; `ownCashAccountId` is the oldest active one. Only an empty account can be archived, archived ones cannot be edited, and only one without entries can be deleted, counting the entries of all households. The ledger still lets an old entry on an archived account be changed or deleted, which gives that account a balance that the totals leave out, so entry screens must deal with this. `inertia/pages/accounts/index.vue` is the pattern for a page with forms in dialogs; its controller shows how service errors become field errors (forms) or an error toast (buttons).

Two people can use the same account name, so never show one by itself: `useAccountNames` (`inertia/lib/accounts.ts`) adds the owner to those that are not one's own. Data for it needs `userId` and `owner`.

Reuse these for money forms:

- `taka({ allowNegative? })` (`app/validators/money.ts`): a VineJS field that takes taka text and gives paisa, capped at `MAX_AMOUNT`. Zero passes; the ledger refuses it for entries. Add `.optional()` if needed
- `<MoneyInput v-model="text" name="amount" allow-negative?>`: the text field, with `id` and `aria-*` passed to the input
- `<Money :paisa>` and `taka(paisa)` / `parseTaka` from `~/lib/money`
- `<FormField id label error? hint? v-slot="{ attrs }">`: label, hint and error around a control
- `<ResponsiveDialog v-model:open title description?>`: dialog from 768 px, drawer on phones; returns focus to whatever had it

A form's `errors` are typed from the first validator its controller calls, so cast them when a form has more fields.

## UI

Tailwind 4 (through `@tailwindcss/vite`) and shadcn-vue (new-york, neutral, lucide icons from `@lucide/vue`). Components live in `inertia/components/ui/` (generated, so lint and prettier skip it), `cn` is in `inertia/lib/utils.ts`, and theme tokens are in `inertia/css/app.css`. To add a component, run from the repo root (`components.json` uses the `~/` path in the root `tsconfig.json`):

```sh
npx shadcn-vue@2.9.0 add <name>
grep -rl 'from "cn"' inertia/components/ui | xargs -r sed -i 's#from "cn"#from "~/lib/utils"#'
npm uninstall cn
```

The last two lines are required: the registry imports from the `cn` package, which this project does not use. Also check `git diff package.json` for dependencies you did not expect.

The theme preference (`light`, `dark` or `system`, the default) is in the `app_theme` cookie. The server validates it (`app/services/theme.ts`), an inline script in `inertia_layout.edge` sets the `.dark` class before first paint, and `inertia/composables/use_theme.ts` handles changes.

## Entries: the form and the list

- The add and edit form is `inertia/components/transactions/entry_form.vue`, hosted once by the app layout. Open it with `openNewEntry()` or `openEditEntry(entry)` from `inertia/lib/entry_form.ts`. An entry with `canChange` false opens read-only (`entry_view.vue`).
- A select of the account that money leaves takes `usableAccounts(accounts, ...keep)` (`inertia/lib/accounts.ts`). Keep the saved and the chosen one, so that a right taken away meanwhile does not empty the field. The target of a transfer offers all.
- A form whose entry or loan can disappear while it is open passes `onHttpException` and returns false on a 404, or the error page replaces it.
- Its choices come from the shared prop `entryForm` (`entryFormOptions` in `app/services/transactions.ts`), sent with every signed-in page: the household's active accounts, with their owners and `canSpend`, categories, the members as `people` (the person first), own cash account, today. Keep it to three light queries.
- Saving redirects back with the query string (`response.redirect().withQs().back()`); plain `back()` drops the list's filters.
- The list's filters are in the URL and read by `readFilters`, which ignores bad values. `for` is `household`, `personal` or a member's id; it lists only expenses, and someone outside the household finds nothing.
- Choices side by side, such as the type of an entry, are `components/segmented.vue`.
- With only an account (and month) as filter, and "See balance" on it, `listEntries` also returns `otherEntries`: what other households did with that account. They have a date, direction and amount, and the household's name only for its members. Never select more there. They count in the paging, not in the totals.
- Flash `warning` is a second toast that does not replace `success`.
- A drawer's swipe gesture swallows taps on elements that are not buttons or inputs: put `data-reka-swipe-ignore` on custom lists inside `ResponsiveDialog`.
- `deleteEntry` returns the entry with its attachments loaded; pass their `storagePath`s to `removeFiles` after the commit.

## Attachments

Files of an entry (any `transactions` row, loan repayments included) are handled only by `app/services/attachments.ts`. They are stored under a random name in `ATTACHMENTS_PATH` (default `storage/attachments` under the app root, ignored by git; set an absolute path on a persistent volume in production), with details in `attachments`.

- To save: `saveWithAttachments((client) => ledgerWrite(..., { client }), { add, removeIds }, member)`. The write must leave the entry's row and accounts locked, which enforces the limit of 10 and the rights. Files are written before the commit and removed if anything fails; removed ones are unlinked after it. It throws `AttachmentError` for the `attachments` field.
- Uploads: `multipart.autoProcess` is off in `config/bodyparser.ts`, because the body parser runs before auth. A route that takes files must be inside the `auth` group and use `middleware.entryUploads()`, which sets `ctx.uploads`; elsewhere a multipart body is ignored. The CSRF token has to be in the header.
- The type comes from the content (`app/services/file_type.ts`), never the name or the browser. Limits and messages are shared with the browser in `app/services/attachment_rules.ts`, so keep it free of server imports.
- `GET /attachments/:id` needs sign-in, opens only files of the open household whose entry or loan the person can see, and sends a sandbox CSP and `no-store`; images and PDFs open inline, the rest download.
- The form field is `inertia/components/transactions/attachment_field.vue`; loan screens can reuse it.
- Tests get their own temporary folder (`tests/suite_env.ts`).

## Reports

Read month and category figures only from `app/services/reports.ts` (`monthTotals`, `monthSeries`, `categoryTotals`, `compareMonths`), so every screen agrees. They take the `Member` and count only the household's entries, except `personalMonthTotals` (a person's own accounts, in all households). Spending is everyone's, and also works with only a household; income is what the member can see. `net` is about viewable accounts only, so it can differ from income minus expense. Only income and expense count. `contributions(member, month)` says who paid the household's spending: each member (also with nothing), by name then id, with the `household` and `personal` costs paid from their accounts (`from_owner_id`, whoever recorded them), their `total`, and `spentOnThem`, the personal costs that were for them, plus `totals` of these. Categories roll up to their current parent, and archived ones stay in, flagged. Percentages are left to the screen; `previous` can be 0.

## Limits and savings

`app/services/budgets.ts` is the only place that reads or writes limits and the savings target; it throws `BudgetError` with a `field`. Spending comes from the report service.

- `category_limits` and `budgets` have no `household_id`: theirs is the category's. Their functions take the household first; the worker, which has no person, takes it from the expense. A savings target has a `user_id` instead: its functions take the person.
- `category_limits` and `savings_targets` hold a row for each month in which the default changed (`from_month`), valid until the next row. So never update an older row, and record a removed default as a row with a null `amount`. `budgets` holds the overrides of single months; null there is "no limit this month".
- `setDefaultLimit` and `setSavingsTarget` always start in the current month. Only `setMonthLimit` can change another month.
- Totals count a parent's limit instead of its subcategories' limits, so do not add up the rows of `budgetOverview` on a screen.
- `limitStatuses(household, categoryId, month, { client })` gives what an expense counts toward: the category, then its parent, only those with a limit.

## Budgets

- `app/services/budgets.ts` owns limits and the savings target; `/budgets` reads `budgetOverview(member, month)` only. Its `savings` are the person's: their target against the net of their own accounts in all households (`personalMonthTotals`); the rest is the household's. The screen's month is `readBudgetMonth` (up to 12 months ahead, else this month).
- A usual limit always starts this month, so past months get only their own limit (`limit_form.vue` offers no usual-limit change there). The form prefills the usual limit from this month's overview, not the viewed month's.
- `router.delete(url, options)` takes its options second, unlike `post` and `put`; with `{}` there, `onSuccess` never runs.
- After changing routes, start `npm run dev` once: only the dev server rewrites the client's route list (`.adonisjs/client/registry`), not `build` or the tests.
- `MonthSwitcher` (`components/month_switcher.vue`) is shared with `/reports`.

## Limit alerts and the worker

An expense that reaches a limit goes through these steps:

1. `app/services/ledger.ts` calls `queueLimitCheck` after every write that can raise a total. It adds a `limit_checks` row in the same transaction and, after the commit, dispatches the `CheckLimits` job with the row's id. **Any new code that writes an expense outside the ledger must call it too.**
2. The worker runs `runLimitCheck(id)` (`app/services/limit_checks.ts`): in one transaction it saves the `notifications` with one `notification_recipients` row per member of the expense's household (`saveAlert`, shared with reminders, always takes its `recipients`), and `done_at`. It looks at current totals, not those when the expense was saved.
3. `deliverAlerts(alerts)` in `app/services/alert_delivery.ts` runs after that commit. Live messages and web push go there. It never throws, is called once and is not retried; web push makes up for that with its own rows (see Web push).

- Never await a dispatch while saving: with Redis down it takes about 10 seconds to fail. The row is what counts. The worker (`commands/worker.ts`) also sweeps unfinished rows at start and every minute without Redis, and removes finished ones after 30 days.
- The worker locks the entry before its `limit_checks` row, like deleting an entry does.
- Read alerts with `app/services/notifications.ts`. They keep a copy of the names and amounts, since the expense and category can be deleted.
- `config/queue.ts` uses the main Redis connection and its key prefix. `queue:work` is not registered, because it has no sweep. `@adonisjs/queue` is experimental, so keep its version exact.
- Tests replace the queue with `queue.fake()` (`tests/bootstrap.ts`), and nothing is dispatched inside a global transaction. Call `runLimitCheck` or `sweepLimitChecks` to do the worker's part.

## Live alerts and notifications

- `deliverAlerts` (`app/services/alert_delivery.ts`) sends saved alerts through each entry of `CHANNELS`, only to their recipients. It works in the worker and in the web server. Their words come from `app/services/alert_text.ts`, shared with the browser.
- **The words are per person**: `householdName` is set only for someone who is in several households, and then the title names it. So make messages with `alertMessages(copies)`, where a copy is a notification and a user, never once for everyone.
- `notifications.household_id` is null for `card_due`, and for `invited`, as that person is not in the household yet: nothing may open or name it by id. `notifications_shape_check` says which columns each kind has, so a new kind has to replace it.
- The three kinds about invitations name the household in their title for everyone, from a copy, so their `householdName` is null. Put names that others chose into words only through `typed` and `shortEmail` (`alert_text.ts`), which cut them and drop line breaks and invisible characters.
- `POST /notifications/:id/open` opens the notification's household, then goes to what it is about. The server works out the address (`targetOf`). The list is over all of a person's households, and works without one.
- Each person has one live channel, `alertChannel(userId)`. `start/transmit.ts` refuses every other name itself, because Transmit allows channels it has no rule for and its patterns ignore some slashes.
- Live messages use Transmit over Redis: the worker publishes, the web server holds the streams. ioredis does not prefix pub/sub names, so `config/transmit.ts` puts `REDIS_KEY_PREFIX` in the channel. Import from `@adonisjs/transmit/transports/redis`; `/transports` also loads MQTT, which is not installed. A message published while either side has no Redis is lost; the saved alert is not.
- `start/transmit.ts` (web and tests only) has the routes, all behind `middleware.liveAuth()` (401, never a redirect). Requests that screens make by themselves must be listed in `isQuietRequest`, which keeps them from saving the session or using "Remember me".
- Open streams are ended on logout, and within 30 seconds of a password change (`app/services/live_streams.ts`). A session that only expires keeps its open stream.
- In the browser, `inertia/lib/alerts.ts` holds the one stream and the unread count, started by the app layout. Do not `toast.dismiss()` everything: that would remove alert toasts.
- The bell is deliberately not in `navItems`, so that it does not take a bottom bar slot.

## Web push

- Keys (`VAPID_*`) are optional and come from `pushKeys()` in `app/services/push_keys.ts`; null means push is off. `node ace push:keys` adds them to `.env` and never replaces any. The web server and the worker need the same ones.
- `push_deliveries` has one row per alert and device still to be sent. `queuePushes` saves them with the alert, for its recipients' devices, `startPushes` claims and sends what is due without being waited for, and the worker's sweep picks up the rest. A row is deleted once accepted, after 5 attempts, or at `expires_at`: 6 hours after the expense changed, the end of the day for a reminder, or 24 hours for an invitation (never later than the invitation itself) or its answer. The push of an invitation is dropped when it can no longer be answered, which `onlyWanted` checks at each attempt. A repeat has the same notification tag, so it replaces the first.
- 404 and 410 delete a subscription, except in its first minute: Google answers 410 for brand-new ones. Do not use the "Topic" header, as Google keeps only four per device.
- `app/services/push_subscriptions.ts` knows the browser by its signed `push_device` cookie, which outlives the session: push goes on when a session expires, and stops on logout, when someone else signs in there, or on a password reset. `signIn` calls `recogniseDevice` for that. Endpoints must be on its list of push services. Never log or show an endpoint.
- In the browser, `inertia/lib/push.ts` compares the shared prop `push` with the browser's own state and repairs it. Its changes run one at a time (`inTurn`).
- `public/sw.js` is served as it is. It must show a notification for every push and must not get a `fetch` handler. New files in `public/` need their path in `config/static.ts`.
- Tests use `fakePushService` (`tests/helpers/push.ts`). Await `pushesSettled()` before a test ends.

## Scheduled costs and reminders

- `app/services/scheduled_items.ts` owns scheduled costs and throws `ScheduledItemError` with a `field`, also for what the ledger refuses. A cost is only a plan until `markPaid` records its expense through the ledger. The row in `scheduled_payments`, unique per item and due date, is what makes that happen once.
- A cost stays in the household it was made in. PostgreSQL refuses a category, an account owner or a creator that is not of it, and a payment that links two households. Its row has `account_owner_id`: `checkReferences` returns it, so save it with `account_id`. Deleting the account clears both, in all households of its owner.
- Due dates are always counted from `anchor_on` (`occurrence` in `app/services/dates.ts`), never from the last one, so that the 31st returns after February. Only a new due date or frequency moves the anchor.
- `next_due_on` is the first unpaid date and is only set by `saveNextDue` or a new schedule. Read due dates with `unpaidOccurrences(household, { from?, to })`, as an item can have several.
- Deleting the expense makes its date unpaid again: `deleteEntry` calls `lockPaymentOf`, and `reopenPayment` once the rights are checked (`app/services/scheduled_payments.ts`, which must not import the ledger). The payment's row stays with a null `transaction_id`, because the schedule may have moved since. Any other way of deleting entries must call them too, or the database refuses.
- Lock order: entry, scheduled item, accounts by id, category.
- A card's bill is what was owed at the end of its last statement date before the due date, minus what arrived since: `cardBills` in `app/services/card_bills.ts`. It is not the card's whole debt. Screens give the `Member`, for the cards they can view; the reminders are about `'all'`, and go once to everyone who can view the card in any household (`viewersOf`). When that right ends, `currentCopies` (`notifications.ts`) leaves the reminder out of their list, count and pending push, so read `notification_recipients` through it.
- `runReminders` (`app/services/reminders.ts`) is called by the worker's sweep every minute, not planned in Redis. From 08:00 in Dhaka it makes the reminders for dates 3 days ahead and today, for each household and then for all cards. Each of these is a series of its own in `reminder_days` (a null household is the cards), saved in one transaction with its reminders. One that fails is logged and tried again at the next sweep, without stopping the others. After a pause a series also covers its missed days, up to 14, but none from before its household was made. Pass `now` in tests.
- `notifications.kind` is `limit`, `cost_due`, `card_due` or one of the three about invitations, and a database check says which columns each has. In code, use the `AlertMessage` union from `alertMessage`, not the nullable columns.

## Scheduled screens and Safe to spend

- `/scheduled` (`scheduled_controller.ts`) lists the costs and what is overdue or due in 30 days. Add, edit and pay choices come from the shared prop `entryForm`.
- `app/services/safe_to_spend.ts` is personal, the same in every household: the money in one's own accounts (`ownTotals`) minus the debt on one's own cards, the savings target and unpaid costs to the end of this month in all households (`ownUnpaidOccurrences`: set to one's own account, or added by oneself without one). Card bills are already in the debt, so never subtract them again. Its breakdown links only to `/budgets`, as the accounts and scheduled pages show the open household.
- `app/services/upcoming.ts` merges costs and card bills, also for the dashboard's "Coming up". A card gets one row, because a later bill includes an unpaid earlier one, and bills from before the card was added are left out. Only a cost's next due date is `payable`.

## Loans

- `app/services/loans.ts` owns loans and their entries and throws `LoanError` with a `field`. The ledger refuses to change or delete a loan entry. Loans are not income or spending, and never queue limit checks.
- A loan has at most one `opening` entry (lent: from the account; borrowed: to it); `repayment` entries go the other way. A loan with `predates_app` has no opening entry, because opening balances include it; its amount is what was still owed.
- A loan stays in the household it was made in (`loans.household_id`), also one without entries. PostgreSQL refuses an entry of another household for it, and a creator who is not a member. Every function takes the `Member` or household.
- Outstanding (amount minus repayments) and settled are computed, never stored. Screens take them, and the totals, from `listLoans`, `findLoan` and `loanTotals`, which take the `Member` and cover visible loans.
- Lock order: entry, loan `for update`, accounts by id. Read the repayment sum only after locking the loan.
- With files, pass `addRepayment` or `updateRepayment` to `saveWithAttachments`; for the opening entry, return `(await createLoan(...)).opening!` (or `updateLoan`) from the write. `deleteRepayment` returns the entry with attachments, `deleteLoan` returns `storagePaths`; pass them to `removeFiles` after the commit.
- `/loans` and `/loans/:id` (`loans_controller.ts`) hold the loan and repayment forms (`components/loans/`). A loan from before the app has no entry, so its form refuses files.
- The screens say "Owed to us" and "We owe". The most a repayment can be changed to is `repaymentRoom`.
- Entries carry `loan` (preloaded by `entriesQuery`; null if the member cannot see the loan, and then the row says only "Loan repayment"); `entry_row.vue` words them with `loanEntryTitle` (`inertia/lib/loans.ts`) and links to the loan instead of opening the entry form.

## Dashboard and reports

- Figures come from `app/services/reports.ts` (income and expense entries only) and the accounts service. Pages do not add up money; changes between months come from the services too.
- `/reports` reads `month` and `kind` from the URL with `readReportFilters`, which ignores bad and future months. Its category links open the list with `category` and `month`, and that total must equal the report's figure.
- Charts are Unovis (`@unovis/vue`) inside the shadcn `ChartContainer`, used only by the reports page so that other pages do not load them. Use `useChartTooltip` and `chart_tooltip.vue` rather than Unovis's tooltip, which closes when a finger is lifted. Give every chart an accessible name and a table with the same figures.
- Series colours are the tokens `--chart-income`, `--chart-expense` and `--chart-personal` (household and personal costs in "Who paid") in `inertia/css/app.css`, used as `var(...)` so that charts follow the theme. Do not colour a change as good or bad.
- "Who paid" (`/reports`, after the categories, `who_paid_chart.vue` and `who_paid_table.vue`) and its dashboard block show `contributions` as it is, with no adding up in Vue. Both are left out in a household of one; the dashboard block also when nothing was spent. "Spent on them" opens `/transactions?for=<id>&month=`, but that list only has entries on accounts the viewer may see, so for someone without those rights it can total less than the figure.
- `compactTaka` (K, L, Cr) is for axis labels only.
- `entry_days.vue` lists entries under day headings, on the dashboard and the transactions page.

## Docker image

`Dockerfile` builds one image for the web server and the worker; `README.md` has the commands. Deployment is out of scope, and `compose.yaml` stays for local services only.

- `.dockerignore` is an allow-list, so add any new top-level file or folder that the build needs. `tests/` and `bin/test.ts` stay out.
- In production `SMTP_HOST`, `SMTP_PORT` and `MAIL_FROM_ADDRESS` are required (`start/env.ts`): the app refuses to start without them. The worker runs with `--no-healthcheck`, since the image's health check needs an HTTP server.
- The build needs no `.env`, but it does need the committed `.adonisjs/`: it cannot remake the route list.
- The app folder belongs to root, so the running app can only write to the attachments folder and `/tmp`. Production never generates `database/schema.ts`.
- `GET /health` is a server middleware (`health_middleware.ts`), not a route, so that it sets no cookie and saves no session. Keep PostgreSQL and Redis out of it.
- To try an image, run it with `--network meowth_default` against a test database and a Redis prefix of its own.

## Logs

- Logs are structured (pino): JSON lines on stdout in production, the same fields printed for people elsewhere. Pass details as an object, not inside the message: `logger.error({ err, limitCheckId }, 'Could not check limits')`.
- Every line logged while a request is handled has its `request_id`, from `ctx.logger` and from the shared `logger` service alike (`mixin` in `config/logger.ts`, which needs `useAsyncLocalStorage`). The response carries it as `X-Request-Id`. An id that arrives in that header is kept.
- `start/logging.ts` logs finished requests (`info`), and in development also queries (`debug`), for the web server and the worker. Outside development the URL is logged without its query string, which can hold search text. A new column or table with secrets must be added to `SECRET` in `app/services/query_log.ts`.

## Architecture

**Generated code — don't edit by hand.** Several things are produced by `adonisrc.ts` init hooks and Lucid, and are regenerated by `node ace serve`/`build`/`migration:run`:

- `.adonisjs/server/controllers.ts` — the `controllers` map used in `start/routes.ts` (`[controllers.Session, 'store']`). New controllers in `app/controllers/` appear here automatically; reference them through this map, not by direct import.
- `.adonisjs/server/pages.d.ts`, `.adonisjs/client/*` — typed Inertia page names, shared props (`Data.SharedProps`) and the Tuyau route registry.
- `database/schema.ts` — Lucid schema classes (e.g. `UserSchema`) generated from the migrated DB. Models extend these instead of declaring columns themselves (`app/models/user.ts` does `compose(UserSchema, withAuthFinder(hash))`). To change columns: write a migration, run `migration:run`, and the schema class updates. Column-type overrides go in `database/schema_rules.ts`.

**Request flow.** `start/kernel.ts` registers server middleware (static, cors, vite, inertia) and router middleware (bodyparser, session, shield/CSRF, auth init, `silent_auth`, `verified_email`), plus named `auth`/`guest`/`household` middleware. `start/routes.ts` groups guest-only routes (login, register), the pages for a forgotten password, to confirm an address and for the link of an invitation, auth-only routes (logout, notifications, households, answering an invitation) and those that also need a household (see Households); `/` only redirects. Routes get names automatically from controller + method (e.g. `session.store`, `session.destroy`).

**Inertia bridge.**

- Controllers return `inertia.render('<page path>', props)`; pages live in `inertia/pages/**` and are resolved by path (`auth/login` → `inertia/pages/auth/login.vue`).
- `app/middleware/inertia_middleware.ts` defines props shared with every page (`errors`, `user`, `householdId`, `households`, `preferences.theme` from the `app_theme` cookie, see UI above) and flash data (`success`, `error`). Its `share()` return type is inferred into `SharedProps`, which `inertia/types.ts` wires into `usePage()` typings — add shared data here, not per page.
- Models passed to the frontend go through transformers (`app/transformers/*`, `BaseTransformer`), never raw models. `providers/api_provider.ts` also adds `ctx.serialize()` for JSON responses wrapped in `{ data }` with Lucid pagination metadata.
- On the client, forms and links reference routes by name via `@adonisjs/inertia/vue` (`<Form route="session.store">`, `<Link route=...>`); `inertia/client.ts` exposes the Tuyau client and `urlFor`. Pages pick a layout with `defineOptions({ layout: ... })` from `inertia/layouts/`.
- SSR is off (`config/inertia.ts`); `inertia/ssr.ts` exists if it's enabled.

**A form sent after its session ended** fails the CSRF check, and one from a page of another household is refused by the `household` middleware. `app/exceptions/handler.ts` answers both with an entry in `inputErrorsBag`, not only a toast: Inertia takes empty `errors` for a success, so the form would close and lose what was typed. Do the same for any other refusal that redirects back to a form.

**Imports.** Server code uses Node subpath aliases from `package.json` (`#models/*`, `#controllers/*`, `#validators/*`, `#start/*`, `#generated/*`, etc.) and imports with `.js` extensions resolved to `.ts`. Frontend code uses `~/` → `inertia/` and `@generated/` → `.adonisjs/client/`.

**Layouts.** `inertia/layouts/app.vue` is the signed-in shell: a sidebar from 1024 px, a narrow rail from 768 px, and on phones a top bar and a fixed bottom bar. `inertia/layouts/auth.vue` is the centred card used by login, registration, a forgotten password, confirming an address, the link of an invitation and the error pages. Pages wrap their content in `inertia/components/page.vue`. `/` only redirects, to the dashboard or the login page.

**Navigation.** A new top-level app area gets one entry in `navItems` in `inertia/lib/navigation.ts`, and only once its route exists. All menus are drawn from that list; the phone bottom bar moves what does not fit into a "More" sheet. The "Add" button (centre of the bottom bar, top of the sidebar) is `addAction` in the same file and opens the entry form.

## Family budgeting app

The full requirements are in docs/PLAN.md. Read it before planning any feature.

- Store money as integer paisa, never floating point.
- Transfers, loans and card bill payments are not income or expenses.
- Keep money calculations in services, with tests.
- The app is being opened to the public (docs/TASKS.md, part 2). People belong to one or more households, and what members may see and change is under "Households and permissions" in docs/PLAN.md. Until a task there is done, the sections above describe the code as it is.
- Change the database only through new migrations.
- The task breakdown and the rules every task follows are in docs/TASKS.md.
- Work on one build step from docs/PLAN.md at a time.
- Ask before adding a dependency or departing from the plan.
