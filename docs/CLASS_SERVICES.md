# Class services

**Not started.** The decision: helpers in `app/utils/` are functions, services become classes. Until then services are functions, and a new one is too.

## The pattern

`node ace make:service ledger/ledger` creates `LedgerService` in a file named like ours, so files keep their names. Check that it lands in the right folder.

```ts
@inject()
export class LedgerService {
  constructor(private access: AccountAccessService) {}

  async createEntry(input: EntryInput, member: Member, { client }: WriteOptions = {}) {}
}

@inject()
export default class TransactionsController {
  constructor(private ledger: LedgerService) {}
}
```

## Rules

- **`member` and `client` stay arguments of each call**, never fields. The worker and the commands work for many people, and a write joins the transaction of its caller.
- An injected class needs a value import. With `import type` the container cannot see it.
- What has state for the whole process is a singleton in the container: pushes, mails, live streams, stopping.
- Files without `_service` stay as they are: rules, texts, drivers and transports.
- `access_sql.ts` and `loan_rules.ts` are only for their own folders. As classes they must not become a way around that.
- Lock order and the messages do not change. Convert in one commit, change behaviour in another.

## Where injection does not reach

Transformers have no constructor injection, and Ace commands have it only in their methods. Commands also import services inside `run()`, because these need the booted app, so there use `this.app.container.make(LedgerService)`. Tests use `app.container.make`.

## Order

1. `planning/budget_service.ts` with its controller and tests, as a trial. Decide after it whether to go on.
2. One folder at a time, with all tests after each.
3. `ledger/`, `loans/` and `access/` last, as most others use them.

## To decide then

Whether pieces of a query, such as `onlyVisibleEntries` and `memberIds`, become methods or stay functions. They have no state and are used inside other queries, which speaks for functions.

## What it costs

Counted before the services were grouped into folders: 318 exported functions, and about 850 import lines, 556 of them in tests.
