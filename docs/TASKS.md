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
