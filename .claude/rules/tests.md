---
paths:
  - 'tests/**'
---

# Tests

- They run against a real PostgreSQL and Redis (`npm run services:up`). S3 tests need SeaweedFS.
- After adding a controller, page or route, run `node ace test <suite>`: the npm scripts do not regenerate `.adonisjs/`.
- A `--files` value matches the end of a name, so start it with `/`.
- `TEST_SLOT=<1 to 99>` gives a run a database, ports, prefix and bucket of its own. Use a different one for each run of the same suite at the same time.
- Use `tests/helpers/`: `createPerson`, `createOtherHousehold`, `memberFor`, `giveAccess`, `insertEntry`, `queriesOf`. An account needs a `userId` unless it is the first person's.
- Before a test ends, await what runs later: `mailsSettled`, `pushesSettled`, `invitationsSettled`.
- Tests can fail when they run across midnight in Dhaka.
