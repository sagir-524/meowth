# Running in production

Docker is the supported way, with the image of `Dockerfile` and `deploy/compose.yaml`. PostgreSQL, Redis, SeaweedFS, Caddy and the deploy script belong to the infra repository, whose README has the first setup. PM2 is an alternative that is not used.

## Deploying

Push to `main`, then run the infra repository's `deploy.sh meowth` on the server. Nothing checks the code on the way, so run lint, types and tests before pushing.

`deploy.sh` gets the newest commit and builds the image, tagged with the commit id. It runs the migrations while the old version still works, starts the new image beside it, and replaces the containers only once that is healthy. Caddy holds requests for the few seconds without a web server. Live streams end, and the screens connect again.

- On the server, `/srv/apps/meowth` has the code in `src`, `app.env` with the settings, `.env` with the image's tag, and `compose.yaml`, which each deploy copies from `deploy/compose.yaml`.
- The project is named `meowth-production`. It must differ from that of the local `compose.yaml`, or Docker takes the containers of one for those of the other.
- **Commands** run in that folder: `docker compose exec web node ace.js user:create`.
- **Going back**: `deploy.sh meowth <older commit>`. That does not undo migrations. If the old code cannot work with the new tables, first run `docker compose run --rm migrate node ace.js migration:rollback --force` with the new image, which drops what the new columns and tables hold.
- **A migration that breaks the running version** needs `docker compose stop web worker` before the deploy.

## PM2, not used in production

| Process         | Mode    | Count                 | `max_memory_restart` |
| --------------- | ------- | --------------------- | -------------------- |
| `meowth-web`    | cluster | 2, or `WEB_PROCESSES` | 700 MB               |
| `meowth-worker` | fork    | 1, never more         | 500 MB               |

Each process used about 190 MB when idle. A web process reached 390 MB under 1500 page requests and 400 MB of uploads, the worker 200 MB.

The file needs two variables in the shell, both absolute paths, and refuses to load without them:

- **`APP_DIR`**: the `build` folder **through the link** to the current release. PM2 keeps the path as given, so each new process follows the link. The file's own folder would be the one behind the link, which PM2 would start for ever.
- **`ENV_PATH`**: the folder with the `.env` file (`README.md` lists what goes in it). A process reads it each time it starts, so a changed value needs only a reload.

PM2 gives its processes the environment of the shell that started them, which **wins over `.env`**, and `pm2 save` writes it to `~/.pm2/dump.pm2`. So set only these two, `NODE_ENV=production` and `WEB_PROCESSES`, and none of the app's settings.

### Folders

```
<root>/releases/<name>/   one checkout for each release
<root>/current            a link to one of them
<root>/env/.env           the settings, chmod 600
<root>/attachments/       only with DRIVE_DISK=fs: ATTACHMENTS_PATH
```

With `DRIVE_DISK=fs`, `ATTACHMENTS_PATH` must be such a folder outside the releases. Its default is inside the release, so the next one would not find the files.

### Release

Node 24 and PM2 (tried with 7.1.4) are on the server. Put the code of the release in `<root>/releases/<name>`, then from there:

```sh
export APP_DIR=<root>/current/build ENV_PATH=<root>/env NODE_ENV=production
npm ci --include=dev   # NODE_ENV=production would leave out what the build needs
npm run build
cd build
npm ci --omit=dev
node ace.js migration:run --force   # back up the database first
```

Start it once on a free port, **before** switching. PM2 cannot keep the old processes when the new ones fail to start: each is stopped after 30 seconds, and the site is down.

```sh
PORT=3399 node bin/server.js &
curl --fail --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:3399/health
kill $!
```

Then switch and reload. This reloads the web processes one by one and restarts the worker, with the settings of the new release's file:

```sh
ln -sfn <root>/releases/<name> <root>/current
pm2 startOrReload $APP_DIR/ecosystem.config.cjs
curl --fail --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:3333/health
pm2 list   # all "online", and the restart count stays the same
```

The first time, the same command starts the apps. Then run `pm2 save`, and `pm2 startup` once, which prints the command that makes PM2 start after a reboot. After a new version of Node, run `pm2 unstartup` and `pm2 startup` again.

`WEB_PROCESSES` counts only when the apps are first started. Later, use `pm2 scale meowth-web <number>` and `pm2 save`.

**Commands**, such as `node ace.js user:create`, run in `$APP_DIR` with the same `ENV_PATH` and `NODE_ENV`. Make web push keys with `node ace.js push:keys --print` and copy them into `.env`: without `--print` it looks for the file in the release.

Keep the release before this one. Older ones can go: a `build` folder takes about 0.5 GB.

### Going back

Point the link at the release before and run `pm2 startOrReload` again. If the new processes do not start, use `pm2 restart meowth-web meowth-worker` instead, which does not wait for each of them.

Going back does not undo migrations. If the old code cannot work with the new tables, stop the apps and run `node ace.js migration:rollback --force` **in the new release**, which has the files, before switching. That drops what the new columns and tables hold.

### A migration that breaks the running version

A reload runs old and new code side by side for a moment. When a migration breaks the old code, stop first:

```sh
pm2 stop meowth-web meowth-worker
# migrate, switch the link
pm2 startOrReload $APP_DIR/ecosystem.config.cjs
```

### What a reload does

- With new connections, no request failed, with one web process or two. A client that keeps connections open, as a proxy may, can find one closed as it sends: 2 or 3 requests of about 3600 at each reload. Let the proxy retry, or open a connection for each request.
- Live streams end, and the screens connect again. Mails on their way are sent first.
- `listen_timeout` is 30 seconds: PM2 stops the old process then even if the new one does not listen yet, and its default of 3 was too short on a busy machine. `wait_ready` is not needed.
- While Redis is away, the processes stay up and `/health` answers, pages fail or wait, and all of it recovers by itself. A process that cannot start is tried again, at most every 15 seconds.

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

## Docker image

`Dockerfile` builds one image for the web server and the worker; `README.md` has the commands to run it without `deploy/compose.yaml`. The `compose.yaml` at the top is for local services only.

- `.dockerignore` is an allow-list, so add any new top-level file or folder that the build needs. `tests/` and `bin/test.ts` stay out.
- In production the mail variables are required (`start/env.ts`, see [accounts-and-email.md](accounts-and-email.md)): the app refuses to start without them. The worker runs with `--no-healthcheck`, since the image's health check needs an HTTP server.
- The build needs no `.env`, but it does need the committed `.adonisjs/`: it cannot remake the route list.
- The app folder belongs to root, so the running app can only write to the attachments folder and `/tmp`. With `DRIVE_DISK=s3` the folder stays empty, but `/tmp` still takes every upload first. Production never generates `database/schema.ts`.
- `GET /health` is a server middleware (`health_middleware.ts`), not a route, so that it sets no cookie and saves no session. Keep PostgreSQL, Redis and the store of attached files out of it.
- To try an image, run it with `--network meowth_default` against a test database and a Redis prefix of its own.

## Stopping

On SIGTERM, on SIGINT from PM2, and for the worker on both, a process finishes what it has (`app/services/stopping.ts`, `providers/stop_provider.ts`):

1. Live streams are closed, and the server takes no new connections. The worker takes no new jobs.
2. Requests are answered, and running jobs and sweeps end.
3. `afterAnswer` work, then mails and pushes, are waited for. This comes after the requests, which can start some, and before any connection closes. `stop_provider.ts` has to stay the last provider in `adonisrc.ts`, as they shut down in reverse order.
4. The mail, Redis and database connections close.

- A request with files is one of those in step 2. One that is cut off while it uploads saves no entry, but can leave files in the store.
- Steps 1 to 3 have 15 seconds **together** (`STOP.work`). Then requests are cut off, and the log says which kinds of mails and later work were given up, without addresses. Step 4 has 3 more seconds (`STOP.closing`), after which the process ends whatever is still open.
- So it is gone after 18 seconds at most. **Give it 25 before it is killed**: `kill_timeout` in `ecosystem.config.cjs` (PM2's default is 1.6 seconds), `docker stop -t 25`.
- PM2 starts a process with a channel to itself, which would keep it alive. `stop_provider.ts` lets go of it, and so do `bin/server.ts` and `bin/console.ts` for a process that failed to start, which PM2 would otherwise show as online for ever.
- `tests/functional/processes.spec.ts` starts the real app in processes of its own, with `tests/helpers/app_process.ts`.

## Logs

- PM2 writes `meowth-web-out.log`, `meowth-web-error.log` and the worker's two under `~/.pm2/logs`. It does **not** rotate them: set up `logrotate` with `copytruncate`, or the `pm2-logrotate` module. With Docker, read `docker logs`.
- Logs are structured (pino): JSON lines on stdout in production, the same fields printed for people elsewhere. Pass details as an object, not inside the message: `logger.error({ err, limitCheckId }, 'Could not check limits')`.
- Log an error as `err`, never under another name: `visibleError` (`app/services/query_log.ts`) then takes out the values that PostgreSQL repeats, such as an address that exists already or a whole refused row.
- Every line logged while a request is handled has its `request_id`, from `ctx.logger` and from the shared `logger` service alike (`mixin` in `config/logger.ts`, which needs `useAsyncLocalStorage`). The response carries it as `X-Request-Id`. An id that arrives in that header is kept.
- `start/logging.ts` logs finished requests (`info`), and in development also queries (`debug`), for the web server and the worker. Outside development the URL is logged without its query string, which can hold search text. A new column or table with secrets must be added to `SECRET` in `app/services/query_log.ts`.
