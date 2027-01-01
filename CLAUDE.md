# CLAUDE.md

Meowth is a budgeting app for households, **live with real data**. AdonisJS 7 (TypeScript, ESM, Node >= 24) with Inertia and Vue 3, Lucid on PostgreSQL, Redis, VineJS, Tuyau for typed routes, and Japa for tests.

## Where things are written

Read only what the task needs:

- `docs/PLAN.md`: what the app does and its rules. Read the section concerned before planning a feature, and update it when a decision changes a rule.
- `docs/ROADMAP.md`: what to build next. `docs/HANDOFF.md`: what is left before going public. Remove a point from either once it is done.
- `docs/guide/`: how it works. **Read the guide of an area before you change or review its code**, as it holds rules that the code does not show. When a change makes a guide wrong, correct it in the same change.

| Guide                    | Area                                                                             |
| ------------------------ | -------------------------------------------------------------------------------- |
| `architecture.md`        | New page, route, model or service; words, middleware, Inertia, refusals, imports |
| `accounts-and-email.md`  | Registering, sign-in, passwords, rate limits, sending mail                       |
| `households.md`          | Members, leaving, deleting, invitations, `X-Household-Id`, the isolation test    |
| `account-access.md`      | Who may see and use an account, the privacy test, shared money form pieces       |
| `ledger.md`              | Money, dates, entries, categories, report figures                                |
| `locks.md`               | The order in which every write locks rows                                        |
| `entries.md`             | Entry form, list and filters, attached files                                     |
| `limits.md`              | Category limits, savings target, limit alerts, the worker                        |
| `notifications.md`       | Saved alerts, live messages, web push                                            |
| `scheduled-and-loans.md` | Scheduled costs, reminders, card bills, Safe to spend, loans                     |
| `ui.md`                  | Tailwind, shadcn-vue, theme, dashboard, charts                                   |
| `operations.md`          | Deploying, Docker, S3, stopping, logs                                            |

More rules load by themselves from `.claude/rules/` with the files they are about.

## Commands

Setup is in `README.md`. The services run in Docker on `127.0.0.1`: PostgreSQL 5433, Redis 6380, Mailpit 1026 (read mail at 8026), SeaweedFS 8333. **Ports 5432 and 6379 belong to other software: don't use or touch them.**

- `npm run services:up` / `services:down`
- `npm run dev`, and `npm run worker` beside it for alerts and reminders
- `npm run lint`, `npm run format`, `npm run typecheck` (server and `inertia/`)
- `npm test`, or `npm run test:unit` / `test:functional`, which can run at the same time
- One file: `node ace test functional --files=/loans.spec.ts`. One test: `--tests="title"`
- `node ace migration:run` also regenerates `database/schema.ts`

## Rules for every change

- **Money** is whole paisa, never floating point. Only services calculate it, with tests; pages never add it up. Transfers, loans and card bill payments are not income or expenses.
- **"Today"** is in Asia/Dhaka and comes from `app/utils/dates.ts`. Dates without a time are `YYYY-MM-DD` text.
- **What someone may not see does not exist for them**, and no message or figure may hint at it. Only `app/services/access/` decides, on the server. An id of another household behaves like one that does not exist.
- Nothing may tell whether an email address has an account, except registering with it.
- Never log or show passwords, tokens, push endpoints or addresses.
- Do not edit generated files: `.adonisjs/`, `database/schema.ts`, `inertia/components/ui/`.
- Ask before adding a dependency or departing from the plan.
