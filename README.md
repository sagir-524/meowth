# Meowth

A budgeting app for one household: accounts, income and expenses, category
limits with alerts, scheduled costs and loans. There is no public sign-up, and
everyone who signs in sees everything and can change all of it except the
accounts of others. The requirements are in [docs/PLAN.md](docs/PLAN.md).

## Local development

Needs Node 24 and Docker. Only PostgreSQL and Redis run in Docker, on ports 5433
and 6380.

```sh
npm install
cp .env.example .env && node ace generate:key
npm run services:up
node ace migration:run
node ace user:create
npm run dev
```

Run `npm run worker` beside the dev server for alerts and reminders.
[CLAUDE.md](CLAUDE.md) has the other commands.

## Running with Docker

One image runs both parts of the app. You need both, plus a PostgreSQL 17
database and Redis.

- The **web server** serves the screens (the default command).
- The **worker** sends limit alerts and reminders.

### Build

```sh
docker build -t meowth .
```

### Settings and secrets

Put the settings in a file outside the repository, such as `~/meowth.env`, run
`chmod 600 ~/meowth.env`, and pass it with `--env-file`. Give the web server,
the worker and every command **the same file**. Docker takes each line as it
is: do not use quotes, and `${HOST}` is not expanded.

```sh
APP_KEY=
APP_URL=https://budget.example.com
DB_HOST=
DB_USER=
DB_PASSWORD=
DB_DATABASE=
REDIS_HOST=
REDIS_KEY_PREFIX=meowth:
```

Inside a container, `127.0.0.1` is the container itself. If PostgreSQL and Redis
run in Docker, add `--network <their network>` to every command below and use
their service names as the hosts.

| Variable            | Needed | Default in the image          | Meaning                                                                                      |
| ------------------- | ------ | ----------------------------- | -------------------------------------------------------------------------------------------- |
| `APP_KEY`           | yes    |                               | Encrypts cookies. Keep it: a new one signs everyone out                                      |
| `APP_URL`           | yes    |                               | The address people open. The app checks that it is a URL                                     |
| `DB_HOST`           | yes    |                               | PostgreSQL host                                                                              |
| `DB_PORT`           | no     | `5432`                        | PostgreSQL port                                                                              |
| `DB_USER`           | yes    |                               | PostgreSQL user                                                                              |
| `DB_PASSWORD`       | yes    |                               | PostgreSQL password                                                                          |
| `DB_DATABASE`       | yes    |                               | Database name. It must already exist                                                         |
| `REDIS_HOST`        | yes    |                               | Redis host                                                                                   |
| `REDIS_PORT`        | no     | `6379`                        | Redis port                                                                                   |
| `REDIS_PASSWORD`    | no     |                               | Redis password, if it has one                                                                |
| `REDIS_KEY_PREFIX`  | yes    |                               | Start of every Redis key, such as `meowth:`. Each installation sharing a Redis needs its own |
| `SESSION_DRIVER`    | no     | `redis`                       | Leave as it is (`memory` is for tests)                                                       |
| `LIMITER_STORE`     | no     | `redis`                       | Where failed sign-ins are counted. Leave as it is                                            |
| `ATTACHMENTS_PATH`  | no     | `/var/lib/meowth/attachments` | Folder of attached files. Mount a volume there                                               |
| `VAPID_PUBLIC_KEY`  | no     |                               | Web push key. Without all three, alerts only appear in the app                               |
| `VAPID_PRIVATE_KEY` | no     |                               | Web push key                                                                                 |
| `VAPID_SUBJECT`     | no     |                               | `mailto:you@example.com` or an `https://` address                                            |
| `NODE_ENV`          | no     | `production`                  | Leave as it is                                                                               |
| `HOST`              | no     | `0.0.0.0`                     | Address the web server listens on                                                            |
| `PORT`              | no     | `3333`                        | Port the web server listens on                                                               |
| `LOG_LEVEL`         | no     | `info`                        | `fatal`, `error`, `warn`, `info`, `debug` or `trace`                                         |
| `TZ`                | no     | `UTC`                         | Leave as it is. Days and months are always Bangladesh time                                   |
| `APP_NAME`          | no     |                               | Name in the logs                                                                             |

Make an `APP_KEY`, and copy the value into the file:

```sh
docker run --rm meowth node ace.js generate:key --show
```

For web push, make one pair of keys, copy both lines into the file and add
`VAPID_SUBJECT`. Do this once: after a change, every device has to subscribe
again. (The other settings must be in the file first.)

```sh
docker run --rm --env-file ~/meowth.env meowth node ace.js push:keys --print
```

### Attached files

Receipts and documents are files in `/var/lib/meowth/attachments`, not in the
database. **Always mount a named volume there** (`-v meowth_attachments:...`, as
below). Without one, Docker makes a nameless volume, and a new container does
not get the old one's files. A folder of the host also works, if user id 1000
can write to it.

### Create the tables and the first user

```sh
docker run --rm --env-file ~/meowth.env meowth node ace.js migration:run --force
docker run --rm -it --env-file ~/meowth.env meowth node ace.js user:create
```

`user:create` asks for the name, email and password. Run it once per person. To
set a new password:

```sh
docker run --rm -it --env-file ~/meowth.env meowth node ace.js user:reset-password
```

### Run

```sh
docker run -d --name meowth-web --restart unless-stopped --env-file ~/meowth.env \
  -p 127.0.0.1:3333:3333 -v meowth_attachments:/var/lib/meowth/attachments meowth

docker run -d --name meowth-worker --restart unless-stopped --no-healthcheck \
  --env-file ~/meowth.env meowth node ace.js worker
```

Stop them with `docker stop`. Ctrl-C does not stop a web server started without
`-d`. If Redis is down, Docker may have to kill the worker to stop it; no alert
is lost by that.

### Upgrade

Back up first. Then:

```sh
docker build -t meowth .
docker stop meowth-web meowth-worker
docker run --rm --env-file ~/meowth.env meowth node ace.js migration:run --force
docker rm meowth-web
docker rm -v meowth-worker
```

and run both again as above. The named volume keeps the files.

### Health check

The web server answers `GET /health` without sign-in, and the image checks it
(`docker ps` shows `healthy`). It only means that the server responds, not that
PostgreSQL or Redis do, so that their outage does not restart the app. The
worker has no web server, so start it with `--no-healthcheck`, or it shows as
`unhealthy`. Read `docker logs meowth-worker` to see that it works.

### HTTPS and reverse proxy

Cookies are only sent over HTTPS, so other devices need a reverse proxy that
provides it. On the same computer, `http://localhost:3333` works in browsers.
The proxy must:

- not compress or buffer `/__transmit/events`, the live alerts stream
- allow uploads of up to 101 MB

The app only believes a proxy's `X-Forwarded-For` header from `127.0.0.1`
(`http.trustProxy` in `config/app.ts`). Through a published Docker port, the
proxy does not look like that, so every visitor counts as one address for the
limit on failed sign-ins. Add the address the proxy connects from (often the
Docker network's gateway) to `http.trustProxy` and build the image again.

### Backups

Back up both the database (`pg_dump`) and the `meowth_attachments` volume, and
keep a copy of the settings file.
