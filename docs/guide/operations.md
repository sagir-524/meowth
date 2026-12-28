# Docker image and logs

## Docker image

`Dockerfile` builds one image for the web server and the worker; `README.md` has the commands. Deployment is not set up yet (see [HANDOFF.md](../HANDOFF.md)), and `compose.yaml` stays for local services only.

- `.dockerignore` is an allow-list, so add any new top-level file or folder that the build needs. `tests/` and `bin/test.ts` stay out.
- In production the mail variables are required (`start/env.ts`, see [accounts-and-email.md](accounts-and-email.md)): the app refuses to start without them. The worker runs with `--no-healthcheck`, since the image's health check needs an HTTP server.
- The build needs no `.env`, but it does need the committed `.adonisjs/`: it cannot remake the route list.
- The app folder belongs to root, so the running app can only write to the attachments folder and `/tmp`. With `DRIVE_DISK=s3` the folder stays empty, but `/tmp` still takes every upload first. Production never generates `database/schema.ts`.
- `GET /health` is a server middleware (`health_middleware.ts`), not a route, so that it sets no cookie and saves no session. Keep PostgreSQL, Redis and the store of attached files out of it.
- To try an image, run it with `--network meowth_default` against a test database and a Redis prefix of its own.

## Shared server

PostgreSQL and Redis are shared with other apps, so each installation limits itself. `start/env.ts` refuses a wrong value at start, with the rules of `app/services/env_rules.ts`; an empty value counts as missing.

- **`DB_POOL_MAX`** (5): connections of each process, web, worker and command alike. Inside `db.transaction`, pass its client to every query: one without it takes a second connection, and when all are held by transactions that each want another, they wait for one another until knex gives up after a minute.
- **`REDIS_DB`** (0): the database of `config/redis.ts`, which sessions, rate limits and the job queue use, and of `config/transmit.ts`. Published messages ignore it, so each app also needs its own `REDIS_KEY_PREFIX`. A number the server does not have is only logged, and database 0 is used.
- **`TRUST_PROXY`** (`loopback`): `http.trustProxy`, see [accounts-and-email.md](accounts-and-email.md).

## Attached files in S3

`DRIVE_DISK=s3` keeps attached files in a bucket (`config/drive.ts`, see [entries.md](entries.md)). `start/env.ts` then needs all five `S3_` variables.

- `S3_ENDPOINT` may be `http://` for a store on the same machine or Docker network. Over any other network use `https://`, or files travel in the open.
- The key should work for this bucket only, and the bucket must be this installation's own.
- The app starts, answers `/health` and works without the store, except for files. Nothing asks for the store at start, so a wrong key shows only with the first file: after setting it up, attach one and open it.
- The client sends no ACLs and the newer checksums only when required, as not every S3 server knows them.
- Its key also has to be allowed to list the bucket, for `attachments:orphans`.

## Files without a row

A save that was cut off or a removal that failed can leave a file that nothing refers to. `node ace attachments:orphans` lists them, for `fs` and `s3` alike; `--delete` removes them. Run it by hand now and then, with the server's environment (in the image `node ace.js attachments:orphans`, with the volume mounted for `fs`). It exits with 1 when it fails or refuses. What it checks is in [entries.md](entries.md).

## Stopping

On SIGTERM, on SIGINT from PM2, and for the worker on both, a process finishes what it has (`app/services/stopping.ts`, `providers/stop_provider.ts`):

1. Live streams are closed, and the server takes no new connections. The worker takes no new jobs.
2. Requests are answered, and running jobs and sweeps end.
3. `afterAnswer` work, then mails and pushes, are waited for. This comes after the requests, which can start some, and before any connection closes. `stop_provider.ts` has to stay the last provider in `adonisrc.ts`, as they shut down in reverse order.
4. The mail, Redis and database connections close.

- A request with files is one of those in step 2. One that is cut off while it uploads saves no entry, but can leave files in the store.
- Steps 1 to 3 have 15 seconds **together** (`STOP.work`). Then requests are cut off, and the log says which kinds of mails and later work were given up, without addresses. Step 4 has 3 more seconds (`STOP.closing`), after which the process ends whatever is still open.
- So it is gone after 18 seconds at most. **Give it 25 before it is killed**: `kill_timeout: 25000` in PM2 for the web server and the worker (its default is 1.6 seconds), `docker stop -t 25`.
- `tests/functional/processes.spec.ts` starts the real app in processes of its own, with `tests/helpers/app_process.ts`.

## Logs

- Logs are structured (pino): JSON lines on stdout in production, the same fields printed for people elsewhere. Pass details as an object, not inside the message: `logger.error({ err, limitCheckId }, 'Could not check limits')`.
- Log an error as `err`, never under another name: `visibleError` (`app/services/query_log.ts`) then takes out the values that PostgreSQL repeats, such as an address that exists already or a whole refused row.
- Every line logged while a request is handled has its `request_id`, from `ctx.logger` and from the shared `logger` service alike (`mixin` in `config/logger.ts`, which needs `useAsyncLocalStorage`). The response carries it as `X-Request-Id`. An id that arrives in that header is kept.
- `start/logging.ts` logs finished requests (`info`), and in development also queries (`debug`), for the web server and the worker. Outside development the URL is logged without its query string, which can hold search text. A new column or table with secrets must be added to `SECRET` in `app/services/query_log.ts`.
