# Running in production

Docker is the supported way, with the image of `Dockerfile` and `deploy/compose.yaml`. PostgreSQL, Redis, SeaweedFS, Caddy and the deploy script belong to the infra repository, whose README has the first setup.

## Deploying

Push to `main`, then run the infra repository's `deploy.sh meowth` on the server. Nothing checks the code on the way, so run lint, types and tests before pushing.

`deploy.sh` gets the newest commit and builds the image, tagged with the commit id. It runs the migrations while the old version still works, starts the new image beside it, and replaces the containers only once that is healthy. Caddy holds requests for the few seconds without a web server. Live streams end, and the screens connect again.

- On the server, `/srv/apps/meowth` has the code in `src`, `app.env` with the settings, `.env` with the image's tag, and `compose.yaml`, which each deploy copies from `deploy/compose.yaml`.
- The project is named `meowth-production`. It must differ from that of the local `compose.yaml`, or Docker takes the containers of one for those of the other.
- **Commands** run in that folder: `docker compose exec web node ace.js user:create`.
- **Going back**: `deploy.sh meowth <older commit>`. That does not undo migrations. If the old code cannot work with the new tables, first run `docker compose run --rm migrate node ace.js migration:rollback --force` with the new image, which drops what the new columns and tables hold.
- **A migration that breaks the running version** needs `docker compose stop web worker` before the deploy.

## Memory and outages

- Each process used about 190 MB when idle. A web process reached 390 MB under 1500 page requests and 400 MB of uploads, the worker 200 MB. `deploy/compose.yaml` limits them to 700 and 500 MB.
- While Redis is away, the processes stay up and `/health` answers, pages fail or wait, and all of it recovers by itself. Docker starts a process that ended again.
- **Never run more than one worker**: each would repeat the sweeps of the others.

## Shared server

PostgreSQL and Redis are shared with other apps, so each installation limits itself. `start/env.ts` refuses a wrong value at start, with the rules of `app/utils/env_rules.ts`; an empty value counts as missing.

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

## Docker image

`Dockerfile` builds one image for the web server and the worker; `README.md` has the commands to run it without `deploy/compose.yaml`. The `compose.yaml` at the top is for local services only.

- `.dockerignore` is an allow-list, so add any new top-level file or folder that the build needs. `tests/` and `bin/test.ts` stay out.
- In production the mail variables are required (`start/env.ts`, see [accounts-and-email.md](accounts-and-email.md)): the app refuses to start without them. The worker runs with `--no-healthcheck`, since the image's health check needs an HTTP server.
- The build needs no `.env`, but it does need the committed `.adonisjs/`: it cannot remake the route list.
- The app folder belongs to root, so the running app can only write to the attachments folder and `/tmp`. With `DRIVE_DISK=s3` the folder stays empty, but `/tmp` still takes every upload first. Production never generates `database/schema.ts`.
- `GET /health` is a server middleware (`health_middleware.ts`), not a route, so that it sets no cookie and saves no session. Keep PostgreSQL, Redis and the store of attached files out of it.
- To try an image, run it with `--network meowth_default` against a test database and a Redis prefix of its own.

## Stopping

On SIGTERM, and for the worker also on SIGINT, a process finishes what it has (`app/services/workflows/stopping_service.ts`, `providers/stop_provider.ts`):

1. Live streams are closed, and the server takes no new connections. The worker takes no new jobs.
2. Requests are answered, and running jobs and sweeps end.
3. `afterAnswer` work, then mails and pushes, are waited for. This comes after the requests, which can start some, and before any connection closes. `stop_provider.ts` has to stay the last provider in `adonisrc.ts`, as they shut down in reverse order.
4. The mail, Redis and database connections close.

- A request with files is one of those in step 2. One that is cut off while it uploads saves no entry, but can leave files in the store.
- Steps 1 to 3 have 15 seconds **together** (`STOP.work`). Then requests are cut off, and the log says which kinds of mails and later work were given up, without addresses. Step 4 has 3 more seconds (`STOP.closing`), after which the process ends whatever is still open.
- So it is gone after 18 seconds at most. **Give it 25 before it is killed**: `stop_grace_period` in `deploy/compose.yaml`, `docker stop -t 25` by hand.
- `tests/functional/processes.spec.ts` starts the real app in processes of its own, with `tests/helpers/app_process.ts`.

## Logs

- On the server, read them with `docker compose logs web` or `worker` in `/srv/apps/meowth`. Docker keeps the last 50 MB of each (`deploy/compose.yaml`).
- Logs are structured (pino): JSON lines on stdout in production, the same fields printed for people elsewhere, on one line except for the stack of an error. Pass details as an object, not inside the message: `logger.error({ err, limitCheckId }, 'Could not check limits')`.
- Log an error as `err`, never under another name: `visibleError` (`app/utils/query_log.ts`) then takes out the values that PostgreSQL repeats, such as an address that exists already or a whole refused row.
- Every line logged while a request is handled has its `request_id`, from `ctx.logger` and from the shared `logger` service alike (`mixin` in `config/logger.ts`, which needs `useAsyncLocalStorage`). The response carries it as `X-Request-Id`. An id that arrives in that header is kept.
- `start/logging.ts` logs finished requests (`info`), and in development also queries (`debug`), for the web server and the worker. Outside development the URL is logged without its query string, which can hold search text. A new column or table with secrets must be added to `SECRET` in `app/utils/query_log.ts`.
