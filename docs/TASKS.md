# Family budgeting app: implementation plan

## Context

The repo is an untouched AdonisJS 7 + Inertia + Vue starter: SQLite, cookie sessions, public signup, hand-written CSS and no tests. `docs/PLAN.md` describes the household budgeting app to build on it. This plan adds your new requirements (shadcn + Tailwind, light/dark/system theme, local Docker, a Dockerfile, Transmit, responsive UI). It splits the work into tasks that subagents run one after another, each validated and committed before the next.

**Your decisions**
- Git: `git init`, then one local commit per validated task. Nothing is pushed.
- I pause after each build step so you can try it.
- A subcategory expense counts toward its own limit and its parent's.
- Safe to spend subtracts the full amount owed on cards.

## Technical choices

| Area | Choice |
| --- | --- |
| UI | `shadcn-vue` (the Vue port of shadcn) with Tailwind 4. It replaces the starter's CSS. |
| Theme | Light, dark or system, with system as default. Reuses the `app_theme` cookie. A small script in the page head prevents a flash of the wrong theme. |
| Local Docker | Own `compose.yaml`. `adonis-sail` is unusable: its only release (2024) requires Adonis 6. There is no official `@adonisjs/sail`. |
| What runs in Docker locally | PostgreSQL and Redis only, on host ports **5433** and **6380** because 5432 and 6379 are taken. The app and worker run on the host, so hot reload stays fast. |
| Realtime | `@adonisjs/transmit` 3 (SSE), with its Redis transport carrying worker messages to the web process |
| Jobs | `@adonisjs/queue` on Redis. Its docs call it experimental, so its version is pinned exactly. |
| Attachments | Local folder set by an env variable, served through a signed-in route. No extra package. |
| Deployment | One Dockerfile whose image runs either web or worker. No production compose, proxy or backup work. |

**New dependencies (approving this plan approves them):** `pg`, `@adonisjs/redis`, `@adonisjs/limiter`, `@adonisjs/queue`, `@adonisjs/transmit`, `@adonisjs/transmit-client`, `ioredis`, `web-push`, `tailwindcss`, `@tailwindcss/vite`, `tw-animate-css`, `reka-ui`, `class-variance-authority`, `clsx`, `tailwind-merge`, `@vueuse/core`, `@unovis/vue`, `@unovis/ts`, and small packages that individual shadcn components require. `better-sqlite3` is removed. Anything else, I ask first.

## Rules every task follows

- **Money:** integer paisa in `bigint` columns. PostgreSQL returns `bigint` and `SUM` as strings, so parsing to safe integers is set up once and tested. Taka input is parsed as text, never through floats.
- **Dates:** transactions use a plain `date`. "This month" and "today" mean Asia/Dhaka.
- **Ledger:** one `transactions` table with positive amounts and type `income`, `expense`, `transfer` or `loan`. Reports read only income and expense. Database checks enforce valid combinations.
- **Balances** are calculated from opening balance plus entries, never stored. A card's owed amount is its negative balance.
- Accounts and categories with history are archived, not deleted.
- Calculations live in `app/services/` with tests. Models go through transformers. Generated files are never hand-edited.
- Pages must work at 375, 768 and 1280 px, in both themes, using shadcn components.

## Tasks

Models: **Haiku** for repetitive work with a pattern to copy, **Sonnet** for normal features, **Opus** where a subtle mistake would corrupt money or lose alerts.

### Step 1: Setup and login

| # | Task | Model |
| --- | --- | --- |
| 1.1 | `git init` and baseline commit. Update `docs/PLAN.md`: remove Deployment and the VPS step, add your new requirements, decisions and the Dockerfile step. | Me |
| 1.2 | `compose.yaml` with health checks and volumes. Move `config/database.ts`, `config/session.ts`, `start/env.ts` and the env files to PostgreSQL and Redis. Give each test suite its own database, port and Redis prefix so suites can run at the same time. Update `CLAUDE.md`. | Sonnet |
| 1.3 | Tailwind + shadcn-vue in `inertia/`, theme tokens, light/dark/system switch (`theme_toggle.vue`, `inertia_middleware.ts`, `inertia_layout.edge`). | Sonnet |
| 1.4 | Responsive shell in `inertia/layouts/app.vue`: sidebar on desktop, bottom bar with a prominent Add button on phones. Rebuild shared components, login and error pages; remove the marketing page and old CSS. | Sonnet |
| 1.5 | Remove signup. Add `user:create` and `user:reset-password` commands, Remember me, and login rate limiting. `/` goes to dashboard or login. | Sonnet |

**Done when** each person can sign in locally, and signup is gone.

### Step 2: Accounts, categories and transactions

| # | Task | Model |
| --- | --- | --- |
| 2.1 | Migrations and models for accounts, categories, transactions and attachments. Money and month helpers. Built-in categories Bank charges and Unrecorded cash. | Opus |
| 2.2 | Ledger service: create, edit and delete entries, balances, card owed/available, cash count. Tests cover every row of the plan's cash and card table. | Opus |
| 2.3 | Account screens, including cards, archiving and cash count. `user:create` also creates that person's cash account; existing users get one too. | Sonnet |
| 2.4 | Category and subcategory screens, plus an optional starter set. | Haiku |
| 2.5 | Fast entry form (drawer on phones, dialog on desktop) for income, expense and transfer, with own cash preselected. Filterable, paginated list. | Sonnet |
| 2.6 | Attachments: camera or file, 10 MB each, type checked by content, signed-in access only, files removed with their entry. | Sonnet |

**Done when** all entry types work comfortably on phone and desktop, with or without files.

### Step 3: Dashboard and reports

| # | Task | Model |
| --- | --- | --- |
| 3.1 | Report service: month totals, category totals rolled up to parents, month-to-month comparison. Tests prove transfers and card payments are excluded. | Sonnet |
| 3.2 | Dashboard (balances, card debt, month summary, recent entries) and a reports page with charts. | Sonnet |

**Done when** monthly category spending matches the entries.

### Step 4: Limits, savings and alerts

| # | Task | Model |
| --- | --- | --- |
| 4.1 | Budget service: default limit, monthly override, spent/remaining/saved, household savings target. Changing a default does not rewrite past months. | Opus |
| 4.2 | Budget screen with progress bars and month switcher. | Haiku |
| 4.3 | Queue, worker and limit-check job. Alerts on added, increased or moved expenses, for the category and its parent. Retries never create duplicate alerts, and a queue failure never blocks saving. | Opus |
| 4.4 | Transmit: signed-in-only channel, live toasts, unread badge, notification list with read state per person. **First proves that a message from the worker reaches the browser**, since the docs don't cover that case. Fallback: the web process subscribes to Redis and rebroadcasts. | Sonnet |
| 4.5 | Web push: installable app manifest, service worker, per-device subscriptions, cleanup of expired devices, unsubscribe on logout. | Opus |

**Done when** an expense at or over a limit reaches a second device, app open or closed.

### Step 5: Scheduled costs

| # | Task | Model |
| --- | --- | --- |
| 5.1 | Scheduled items (once, weekly, monthly, yearly; handles the 31st). Marking paid records one expense, even if pressed twice. Daily 08:00 job reminds 3 days before and on the due date, for costs and cards. | Opus |
| 5.2 | Scheduled cost screens, upcoming list, and Safe to spend on the dashboard, with tests. | Sonnet |

**Done when** reminders arrive and marking paid records an expense.

### Step 6: Loans

| # | Task | Model |
| --- | --- | --- |
| 6.1 | Loan service: lent and borrowed, partial repayments, no over-repayment, settled status, and loans that predate the app. Tests prove reports are unaffected. | Sonnet |
| 6.2 | Loan list, detail and repayment screens, with attachments. | Sonnet |

**Done when** repayments reduce the outstanding amount without touching spending reports.

### Step 7: Docker image

| # | Task | Model |
| --- | --- | --- |
| 7.1 | Multi-stage `Dockerfile` (Node 24, non-root, health check) and `.dockerignore`. README covers env variables, the attachments volume, and the web, worker and migration commands. | Sonnet |
| 7.2 | Final pass over the whole app, fixing what I find. | Me |

**Done when** the image runs web and worker against the local PostgreSQL and Redis.

## How each task runs

1. I start one subagent with the task, its acceptance checks, the relevant files and the rules above. Only one works at a time.
2. It builds, tests and reports. It does not commit.
3. I validate the work myself (below), rather than relying on its report.
4. If something fails, the same subagent gets the specific failures. After two failed attempts I move it to a stronger model or fix it myself.
5. I commit, then start the next task. At the end of a step I stop and tell you what to try.

## Verification

**Every task:** I read the full diff, then run these at the same time, each suite on its own database: lint, server typecheck, client typecheck, unit tests, functional tests, and browser tests once they exist.

**UI tasks:** I drive the app with Playwright at 375, 768 and 1280 px in light and dark, and check for console errors and sideways scrolling.

**Money tasks:** I work out expected figures by hand for a small scenario and compare them with the service and the screen.

**Per step**
- Step 1: start from empty volumes, create two users, sign in, check that `/signup` returns 404, and check that theme follows the system until changed.
- Step 4: two signed-in browsers plus a running worker; cross a limit in one and see the alert in the other. Restart the worker mid-job to check for duplicates.
- Step 7: build the image, migrate, sign in, upload a file, restart the container and confirm the file is still there.

**Needs you:** push on a real phone. iPhones require HTTPS and the app on the Home Screen, so that can only be confirmed after you deploy. Locally I can test push on `localhost`.

## Assumptions to correct if wrong

- If a cash count finds *more* than expected, the extra is recorded as income under Unrecorded cash. The original plan covers only shortfalls.
- Reminders go out at 08:00 Bangladesh time, 3 days before and on the due date.
- The existing `tmp/db.sqlite3` is left alone, and its data is not moved to PostgreSQL.

# Part 2: open the app to the public

The rules are under "Households and permissions" in `docs/PLAN.md`. Steps 1 to 5 here are separate from the steps of part 1.

**The user's decisions**
- A person can belong to several households. Inviting an existing member of *this* household is an error.
- Accounts belong to the person, work in all their households, and have one real balance.
- Three separate switches per member and account: see balance, add expenses, manage.
- A contribution belongs to the owner of the account that paid.
- Members see every expense of their household. Income and transfers on accounts they cannot view are hidden.
- Email goes out by SMTP, with `@adonisjs/mail`. Approving this plan approves that package, `nodemailer` and a Mailpit container.
- Accepting or declining an invitation, and inviting someone who is registered, sends in-app, live and push notifications.

## How the lead runs this

1. Work on the branch `households`. Run tasks in order, **one subagent at a time**: they share the working tree, the test databases and `database/schema.ts`.
2. Start each with the Agent tool, `subagent_type: general-purpose` and the `model` in the table. Tell it to read "Households and permissions" in `docs/PLAN.md`, the code rules and its own task here, `CLAUDE.md`, and the files named. Add: do not commit, do not start other agents, do not touch later tasks, and report what was changed, tested and left open.
3. **Validate it yourself, not from the report:**
   - read the full diff, looking for queries without a household or access check
   - `npm run lint`, `npm run typecheck`, then unit, functional and browser tests
   - every "Done when" point of the task
   - for screens: Playwright at 375, 768 and 1280 px, light and dark, no console errors or sideways scrolling
   - for money: a small scenario worked out by hand
4. If something fails, send the specific failures to the same agent (SendMessage). After two failed attempts, use a stronger model or fix it yourself.
5. Make one local commit per validated task. Push nothing. Tick the task in `docs/TASKS.md`.
6. Continue without pausing, with a short update after each step. Stop only for a decision these rules do not cover.

The app must not be opened to the public before task 5.2 is done.

## Code rules for every task

- Every service read and write of household data takes a required `member: { id, householdId }`. An id from another household gives a 404 on pages, or the service's own "does not exist" error.
- Change the database only with new migrations, and keep `down()` working: the test run rolls back.
- Private figures are left out of the response, never only hidden on screen.
- Lock order stays: entry, scheduled item or loan, accounts by id, category. Check permissions after the account lock.
- Each task leaves all tests passing, adds its own, and updates the parts of `CLAUDE.md` it makes wrong.

## Tasks

**Haiku** follows a pattern that exists, **Sonnet** does normal features, **Opus** does work where a subtle mistake leaks data or corrupts money.

| # | Task | Model | Done |
| --- | --- | --- | --- |
| 1.1 | Branch and docs | Lead | Yes |
| 1.2 | Households, members, switching | Opus | Yes |
| 1.3 | Categories and limits per household | Sonnet | Yes |
| 1.4 | Entries, balances and reports per household | Opus | Yes |
| 1.5 | Scheduled costs and loans per household | Opus | Yes |
| 1.6 | Personal savings and Safe to spend | Sonnet | Yes |
| 1.7 | Alerts, reminders and push per recipient | Opus | Yes |
| 1.8 | Isolation test over every route | Opus | Yes |
| 2.1 | Email, registration, verification | Opus | Yes |
| 2.2 | Forgotten password | Sonnet | Yes |
| 2.3 | Invitations | Opus | Yes |
| 2.4 | Invitation notifications | Opus | Yes |
| 3.1 | Permissions on writes | Opus | Yes |
| 3.2 | Privacy on reads | Opus | Yes |
| 3.3 | Access dialog and private balances on screen | Sonnet | Yes |
| 4.1 | Household or personal: data and services | Sonnet | Yes |
| 4.2 | Household or personal: forms and list | Sonnet | Yes |
| 4.3 | "Who paid" on reports and dashboard | Haiku | Yes |
| 5.1 | README, Docker and configuration check | Haiku | Yes |
| 5.2 | Final security and money pass | Lead | Yes |

### Step 1: Households and isolation

**1.1 Branch and docs.** Create the branch. Put these rules in `docs/PLAN.md`, and this task list and working method in `docs/TASKS.md`. Correct the "Family budgeting app" rules in `CLAUDE.md`.

**1.2 Households, members, switching**
- Tables `households` (name, `owner_id`) and `household_members` (unique household and user). `users.current_household_id` must be one of the person's households.
- Existing users all join one household named "Home", owned by the first user. With no users, create none.
- `app/services/households.ts`: `createHousehold`, `joinHousehold`, `switchHousehold`, `householdsOf`. A person's first household gives them a cash account through `createCashAccountFor`, which moves out of `createUser`.
- `household` middleware puts the member on the context and sends people without a household to a "create household" page. Notifications, push, live routes and logout stay outside it.
- Requests that write carry the household their page was opened in. If it is no longer the current one, refuse and ask to reload.
- Switcher in the sidebar and phone top bar (`inertia/layouts/app.vue`). `user:create` makes a user without a household; the seeder puts its people in one. Test helpers in `tests/helpers/` get a default household.
- *Done when:* a person can create two households and switch, a form from a tab with the old household is refused, and the migration works with zero and with two users.

**1.3 Categories and limits per household**
- `household_id` on `categories`, with names and `system_key` unique per household. `category_limits` and `budgets` inherit it.
- Built-in categories are created by `createHousehold`. Existing ones go to "Home", or are removed if there are no users.
- `member` in `categories.ts` and `budgets.ts`, and in the ledger's category checks and `countCash`. The starter set's lock and check become per household.
- *Done when:* two households can use the same category names and limits without affecting each other.

**1.4 Entries, balances and reports per household**
- `household_id`, `from_owner_id` and `to_owner_id` on `transactions`. Composite foreign keys: category and creator belong to the household, each owner matches the account and is a member. An account's owner never changes.
- Account names become unique per owner. `accounts` gets no household.
- `member` in `ledger.ts`, `transactions.ts`, `accounts.ts`, `reports.ts`, `attachments.ts` and `entryFormOptions`. Accounts of a household are those its members own. `balances.ts` keeps summing every entry of an account.
- Pickers show the owner's name beside the account, since names can repeat.
- *Done when:* one account used in two households has one correct balance, each household reports only its own entries, attachments of another household give a 404, and PostgreSQL itself refuses links between households.

**1.5 Scheduled costs and loans per household**
- `household_id` on `scheduled_items` and `loans`, with the same kind of composite keys, also from `transactions` to `loans`. Keep deleting an account clearing it from scheduled costs.
- `member` in `scheduled_items.ts`, `scheduled_payments.ts`, `loans.ts`, `card_bills.ts` and `upcoming.ts`.
- *Done when:* paying a cost and repaying a loan work only in their own household.

**1.6 Personal savings and Safe to spend**
- `savings_targets` belongs to a person; the existing target goes to the first user. `safe_to_spend.ts`, the savings part of `budgets.ts`, and their screens follow the rule above and say that they cover your own accounts.
- *Done when:* Safe to spend is the same in both households of one person, checked by hand.

**1.7 Alerts, reminders and push per recipient**
- `notifications.household_id`, null for card reminders. `saveAlert` takes its recipients.
- **Fix `queuePushes` in `push_delivery.ts`: it now queues every alert for every subscribed device.** Use only the recipients' devices.
- One live channel per user instead of `alerts`: `alert_text.ts`, `alert_delivery.ts`, `start/transmit.ts`, `inertia/lib/alerts.ts`. Nobody may listen to another person's.
- `limit_checks.ts` takes the household from the entry. `reminders.ts` runs costs per household and cards once, with `reminder_days` to match, so one failure does not stop the others.
- A notification's link opens its household first.
- *Done when:* with the worker running, an alert reaches every member and no one else, in the app, live and in queued pushes.

**1.8 Isolation test over every route**
- A functional test with two separate households. It reads the route list and calls each signed-in route with the other household's ids, expecting a refusal and no change. A route without a case fails the test, so later tasks must add theirs.
- *Done when:* it passes, and removing one household check from a service makes it fail.

### Step 2: Registration, email and invitations

**2.1 Email, registration, verification**
- `@adonisjs/mail` over SMTP. Mailpit in `compose.yaml` on free loopback ports. `SMTP_*` and `MAIL_FROM_*` in `start/env.ts` and `.env.example`. Tests use the package's fake.
- `users.email_verified_at` (existing users are verified) and `email_tokens`. Store only token hashes and add them to `SECRET` in `query_log.ts`. Tokens go in the query string, which production logs omit. Links open a page with a button, so that mail scanners cannot use them up.
- Register and verify pages. An unverified person can only verify, resend or log out.
- One sign-in helper from `session_controller.ts` (login, `session.tag`, `recogniseDevice`), used by registration too. Rate limits as in `login_throttle.ts`.
- *Done when:* a new person registers, verifies through Mailpit and creates a household, and used or expired links are refused.

**2.2 Forgotten password**
- Forgot and reset pages with `email_tokens` and the existing `resetPassword`. The answer and its timing are the same whether or not the email exists. Rate limited.
- *Done when:* a reset signs the person out everywhere and the link works once.

**2.3 Invitations**
- `invitations`: household, email, token hash, inviter, expiry, and accepted, declined or cancelled. One open invitation per household and email.
- `/household` page: members, invitations with their status, invite, resend, cancel, with an entry in `navItems`. Errors: "This person is already in this household" and "already invited", with resend. Otherwise the message is the same whether or not the email has an account.
- Accept or decline from the email link and from the setup page. Signing in or registering first returns to the invitation. Registering through the link verifies the email. Accepting opens the household.
- The row is locked, so it gets one answer. Repeating it changes nothing; a different answer is refused. A declined person can be invited again.
- *Done when:* tests cover: already a member, member of another household (allowed), expired, cancelled, used, wrong email, unverified email, and accept and decline at once.

**2.4 Invitation notifications**
- Kinds `invited`, `invite_accepted` and `invite_declined` with `invitation_id` and copied names: the shape check on `notifications`, `schema_rules.ts`, the `AlertMessage` union and wording in `alert_text.ts`, the list and toasts.
- `saveAlert` in the transaction that answers the invitation; `deliverAlerts` after the commit, not waited for. The invited person's is made after the inviter has their answer, or the time it takes would tell who has an account; the worker makes up for missed ones. Verifying an email notifies about its open invitations.
- `deliverAlerts` now also runs in the web server, so prove that a live message from there arrives exactly once.
- Accept and decline buttons in the list; an answered, cancelled or expired invitation shows its status instead. Pushes are dropped once it is answered, cancelled or expired. Pushes about answers expire after 24 hours. Resending adds no second notification.
- *Done when:* every row of the notification table holds, for the saved notification and the queued push, and in two browsers both the invitation and its answer appear without a reload, also for someone without a household.

### Step 3: Account permissions and privacy

**3.1 Permissions on writes**
- `account_permissions` (account, household, user, `can_view`, `can_spend`, `can_manage`). No row means no access. Existing accounts start private.
- `app/services/account_access.ts` is the only place that decides. Changing access locks the account `for update`.
- Enforce it in the ledger (`checkAccounts`, `updateEntry`, `deleteEntry`, `countCash`), loan and scheduled cost writes, and `lockOwnAccount`.
- *Done when:* tests cover all eight switch combinations against each action, and access removed during a write is respected.

**3.2 Privacy on reads**
- Apply the visibility rules in `entriesQuery`, `listEntries` and its totals, `openAttachment`, `reports.ts`, `cardBills`, `upcoming`, `loans.ts`, `accountOverview` and `archivedBalanceWarnings`, and to recipients of card reminders.
- `AccountTransformer` leaves out balance, card, opening balance and credit limit. "Other household" rows come from their own query that selects only date, direction and amount.
- *Done when:* a test searches the page data of every screen, flash messages and error texts for a private balance, income and transfer, and finds none.

**3.3 Access dialog and private balances on screen**
- "Access" dialog on `accounts/index.vue` with three switches per member of the open household. "Private" instead of a hidden balance. Expense forms offer only accounts you may use; transfer targets offer all. Entries you cannot change open read-only. Reports say when accounts are hidden.
- *Done when:* two people in two browsers see exactly what each combination allows.

### Step 4: Household or personal, and contributions

**4.1 Data and services**
- `personal_for_id` on `transactions` and `scheduled_items`: null means household, otherwise a member of it. Only on expenses. Paying a scheduled cost copies it. Cash count shortfalls are household costs.
- `contributions(member, month)` in `reports.ts`, by `from_owner_id`: per member, household and personal costs paid, their total, and personal costs spent on them. Members with nothing are included.
- *Done when:* the totals equal the household's expense for the month, checked by hand, including a payment from someone else's account.

**4.2 Forms and list**
- Household / Personal choice with a member picker in `entry_form.vue` and the scheduled cost form. A label in the list and a filter kept in the URL (`readFilters`).
- *Done when:* adding, editing and filtering both kinds works on a phone and a desktop.

**4.3 "Who paid"**
- A section on `/reports` with a chart and a table of the same figures, and a short version on the dashboard. Copy the pattern of `category_chart.vue` and `category_table.vue`. No adding up in pages.
- *Done when:* the figures equal those of `contributions`.

### Step 5: Finish

**5.1 README, Docker and configuration.** New environment variables, SMTP in production, `.dockerignore` if needed. *Done when:* the image builds and starts web and worker against a test database.

**5.2 Final pass (lead).** Run `/security-review` on the branch. Run the migrations on a scratch copy of a database with two users and entries, and compare balances before and after. Go through the whole flow in two browsers with Mailpit and the worker: register, verify, invite, accept, decline, second household, share an account, household and personal costs, transfer between members, limit alert.

## Not included

- Leaving or deleting a household, removing a member, and passing on ownership. This is the most likely follow-up.
- Hiding an account's name from one household, and moving an entry between households.
- Captcha, deleting a user account, terms and privacy pages, and deployment.
