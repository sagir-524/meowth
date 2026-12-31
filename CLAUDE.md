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

PostgreSQL, Redis, Mailpit and SeaweedFS run in Docker (`compose.yaml`) on `127.0.0.1:5433`, `127.0.0.1:6380`, `127.0.0.1:1026` and `127.0.0.1:8333`; the app runs on the host. Mailpit keeps every mail the app sends, to read at http://127.0.0.1:8026. SeaweedFS is an S3 store for attached files. The app keeps them in a folder unless `DRIVE_DISK=s3`: the bucket is `meowth`, made on start, and the values are in `.env.example`. Register in the app, or make an account with `node ace user:create`. Ports 5432 and 6379 belong to other software on this machine, so don't use or touch them. The test databases are created by `docker/postgres/init.sql`, which only runs when the data volume is empty.

## Commands

- `npm run services:up` / `npm run services:down` — start (and wait for health) or stop PostgreSQL, Redis, Mailpit and SeaweedFS; data volumes are kept
- `npm run dev` — dev server with HMR (`node ace serve --hmr`); hot-hook reloads controllers and middleware without a restart
- `npm run worker` — background jobs such as limit alerts and reminders; run it beside the dev server. It restarts when a file it uses changes. In production, Docker runs it and the web server (`deploy/compose.yaml`, see the operations guide)
- `npm run build` / `npm start` — production build into `build/`, then run `bin/server.js`
- `npm run lint` / `npm run format`
- `npm run typecheck` — runs `tsc` for the server **and** `vue-tsc` for `inertia/`; both must pass
- `npm test` — all suites, one after another
- `npm run test:unit` / `test:functional` / `test:browser` — one suite; these can run at the same time as each other. They don't regenerate `.adonisjs/`, so run `node ace test <suite>` after adding a controller, page or route
- Single test: `node ace test --files=tests/functional/foo.spec.ts` or `node ace test --tests="test title"`; add `--watch` to rerun on change
- `TEST_SLOT=<1 to 99>` gives a test run a database, ports, Redis prefix, attachments folder and bucket of its own, so that several checkouts, or several parts of one suite, can test at the same time. Set it in the shell, one number for each run that goes on at once. The database (`meowth_test_<suite>_<slot>`) is created when it is missing, and kept. Part of a suite: `TEST_SLOT=7 npm run test:functional -- --files=/auth.spec.ts --files=/loans.spec.ts`. A `--files` value matches the end of a file name, so `accounts` also runs `user_accounts`; the leading `/` keeps to the one file
- `node ace migration:run` — runs migrations **and regenerates `database/schema.ts`**
- `node ace attachments:orphans` — lists stored files that no row knows; `--delete` removes them
- `node ace make:<controller|model|migration|validator|...>` for scaffolding

Test suites (defined in `adonisrc.ts`): `tests/unit/`, `tests/functional/`, `tests/browser/` (no tests there yet) with `*.spec.ts` files. The runner migrates the DB in setup and starts the HTTP server for functional/browser suites. `.env.test` overrides env for tests, and `tests/suite_env.ts` gives each suite its own database (`meowth_test_<suite>`), ports, Redis key prefix, web push keys, mail settings, `APP_URL` and bucket. Tests of the S3 store need SeaweedFS to run. A run without exactly one suite name uses the functional suite's. Tests use the in-memory session store.

## Guides

The details are in `docs/guide/`, one file for each area. **Read the guide of an area before you change or review code in it**, and every guide that applies: a new route that saves an expense needs households, ledger and account access. They hold rules that the code alone does not show.

| Guide                                                       | Read it for                                                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [architecture.md](docs/guide/architecture.md)               | Words, generated files, middleware, Inertia, transformers, imports, layouts, navigation. Read it first for a new page, route or model |
| [accounts-and-email.md](docs/guide/accounts-and-email.md)   | Registering, sign-in, sessions, passwords, rate limits, links in mails, sending mail                                                  |
| [households.md](docs/guide/households.md)                   | Members, the open household, `X-Household-Id`, the isolation test, invitations                                                        |
| [account-access.md](docs/guide/account-access.md)           | Who may see, use and manage an account, the privacy test, account screens, shared money form pieces                                   |
| [ledger.md](docs/guide/ledger.md)                           | Paisa, dates, the shape of entries, personal costs, categories, report figures                                                        |
| [locks.md](docs/guide/locks.md)                             | The order in which every write locks rows, and why                                                                                    |
| [entries.md](docs/guide/entries.md)                         | The entry form, the list and its filters, attached files and uploads                                                                  |
| [limits.md](docs/guide/limits.md)                           | Category limits, the savings target, `/budgets`, limit alerts and the worker                                                          |
| [notifications.md](docs/guide/notifications.md)             | Saved alerts and their words, live messages (Transmit), web push                                                                      |
| [scheduled-and-loans.md](docs/guide/scheduled-and-loans.md) | Scheduled costs, reminders, card bills, Safe to spend, loans                                                                          |
| [ui.md](docs/guide/ui.md)                                   | Tailwind, shadcn-vue, theme, dashboard, reports and charts                                                                            |
| [operations.md](docs/guide/operations.md)                   | Deploying, Docker, S3, stopping, logs                                                                                                 |

When a change makes a guide wrong, correct it in the same change. Put new details in the guide, and only what every task needs in this file.

## Rules for every change

- **Money** is whole paisa in a number. Write entries only through `ledger_service.ts` and `loan_service.ts`, and read balances from `balance_service.ts` and totals from `report_service.ts`. Pages never add up money.
- **Services** are in `app/services/<area>/`. A file that does work ends in `_service`; one with only rules, texts or a driver does not. They are functions, not classes, and an area may use only those below it (lint checks this), see architecture.md.
- **A refusal** is an exception of its area in `app/exceptions/`, which goes back to the form by itself. A button without a form uses `toastRefusal`. See architecture.md.
- **Helpers without business rules** are functions in `app/utils/` (`#utils/*`) and import no service. Among them are `isId` and `safeId` for ids from outside, `inTransaction` for a write that can join a larger transaction, and `isConflict` for a taken name.
- **Dates** without a time are `YYYY-MM-DD` text. "Today" is in Asia/Dhaka and comes from `app/utils/dates.ts`.
- **A member is a row with `left_at is null`.** Read them through `household_member_service.ts`. A new column that names one needs a trigger, see households.md.
- **Household data needs a `Member`** (`memberOf(ctx)`). An id of another household behaves like one that does not exist.
- **What someone may not see does not exist for them**, and no message or figure may hint at it. Only `app/services/access/` decides. Leave private figures out on the server, not on the screen.
- **Every new route** needs a case in `tests/functional/isolation.spec.ts` and, if signed in, `tests/functional/privacy.spec.ts`. A new table is filled in `tests/helpers/full_household.ts`.
- **Lock order**: household, entry, scheduled cost or loan, accounts by id, category, members, household storage, see locks.md. Ask for rights after the accounts are locked.
- **Sign people in only with `signIn`**, and set `email_verified_at` only through `confirming`.
- Nothing may tell whether an email address has an account, except registering with it. What would show in the time an answer takes goes into `afterAnswer`.
- Never log or show passwords, tokens, push endpoints or addresses. New secret columns go in `SECRET` (`app/utils/query_log.ts`).
- Do not edit generated files: `.adonisjs/`, `database/schema.ts`, `inertia/components/ui/`.

## Family budgeting app

What the app does and its rules are in docs/PLAN.md. Read it before planning any feature, and update it when a decision changes a rule.

- Store money as integer paisa, never floating point.
- Transfers, loans and card bill payments are not income or expenses.
- Keep money calculations in services, with tests.
- Anyone can register. People belong to one or more households, and what members may see and change is under "Households and permissions" in docs/PLAN.md.
- Change the database only through new migrations, and keep `down()` working: the test run rolls back.
- Ask before adding a dependency or departing from the plan.
- What is left before going public, the first release on the server included, is in docs/HANDOFF.md. Remove a point there once it is done.
