---
paths:
  - 'app/services/**'
  - 'app/utils/**'
  - 'app/exceptions/**'
---

# Services

- Functions, not classes, in `app/services/<area>/`. A file that does work ends in `_service`. An area imports only areas below it (`SERVICE_AREAS` in `eslint.config.js`); work that joins areas goes in `workflows/`.
- Write entries only through `ledger_service.ts` and `loan_service.ts`. Read balances from `balance_service.ts` and totals from `report_service.ts`.
- Household data needs a `Member`. A member is a row with `left_at is null`: read them through `household_member_service.ts`.
- **Lock order**: household, entry, scheduled cost or loan, accounts by id, category, people, memberships, storage (`docs/guide/locks.md`). Ask for rights after the accounts are locked, in a query of its own.
- Inside a transaction, pass its client to every query. `inTransaction` lets a write join a larger one.
- Send mail, push and alerts after the commit. What would show in the time an answer takes goes into `afterAnswer`.
- A refusal throws the exception of its area, with a `field` and words for people.
- `app/utils/` has no business rules and imports no service. Look there before writing a helper.
- Sign people in only with `signIn`, and set `email_verified_at` only through `confirming`.
