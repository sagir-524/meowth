# Meowth

A budgeting app for families and other households. Anyone can register, confirm
their email address, and then create a household or accept an invitation to one.

- **Several households.** A person can belong to more than one and switch between
  them. Categories, limits, entries, loans and scheduled costs belong to a household.
- **Private accounts.** Each person's accounts are theirs. Other members of a
  household see which accounts there are and every expense of the household, but no
  balance, income, transfer or loan, and they cannot use the account. The owner can
  give each of them "See balance", "Add expenses" and "Manage", in that household only.
- **Household and personal costs.** An expense can be the household's or one
  person's, and the reports show who paid what.
- **Safe to spend and savings** are personal: they cover your own accounts in all
  your households.
- Category limits with alerts, scheduled costs with reminders, card bills, loans,
  reports, and web push for alerts on phones (optional).

The requirements are in [docs/PLAN.md](docs/PLAN.md).

## Local development

Needs Node 24 and Docker. Only PostgreSQL, Redis, Mailpit and SeaweedFS run in
Docker, on ports 5433, 6380, 1026 and 8333. SeaweedFS is an S3 store for attached
files. The app keeps them in `storage/attachments` unless you turn on the `S3_`
lines of `.env`.

```sh
npm install
cp .env.example .env && node ace generate:key
npm run services:up
node ace migration:run
npm run dev
```

Run `npm run worker` beside the dev server for alerts and reminders.

Mail is caught by Mailpit: open http://127.0.0.1:8026 to read it. Register at
http://localhost:3333/register and open the link in the mail to confirm the address.
Or create an account on the command line, which counts as confirmed:

```sh
node ace user:create
```

[CLAUDE.md](CLAUDE.md) has the other commands.

## Running in production

**PM2** on the server is the supported way. `ecosystem.config.cjs` runs the **web
server**, which serves the screens, in two processes, and one **worker**, which
sends alerts, reminders and the notices of invitations. PostgreSQL, Redis and, if
used, the S3 store are set up outside this repository.

### Release

The folders, the first start, going back and migrations that need a stop are in
[docs/guide/operations.md](docs/guide/operations.md). In short, in a new folder
under `releases/`:

```sh
export APP_DIR=<root>/current/build ENV_PATH=<root>/env NODE_ENV=production
npm ci --include=dev && npm run build
cd build && npm ci --omit=dev
node ace.js migration:run --force
# try it on a free port, as the guide shows, then:
ln -sfn <root>/releases/<name> <root>/current
pm2 startOrReload $APP_DIR/ecosystem.config.cjs
curl --fail http://127.0.0.1:3333/health
```

After the first start, `pm2 save` and `pm2 startup`. PM2 does not rotate its logs.

### Settings

Put the settings in a file named `.env` in a folder outside the repository, the
one `ENV_PATH` names, and run `chmod 600` on it. The web server, the worker and
every command read **the same file**.

```sh
APP_KEY=
APP_URL=https://budget.example.com
DB_HOST=
DB_USER=
DB_PASSWORD=
DB_DATABASE=
REDIS_HOST=
REDIS_KEY_PREFIX=meowth:
SMTP_HOST=
SMTP_PORT=
MAIL_FROM_ADDRESS=
```

With PM2, add these lines too. The Docker image sets them itself.

```sh
HOST=127.0.0.1
PORT=3333
DB_PORT=5432
REDIS_PORT=6379
SESSION_DRIVER=redis
LIMITER_STORE=redis
LOG_LEVEL=info
TZ=UTC
```

To send mail through OneSignal instead of an SMTP server, replace the two `SMTP_`
lines with `MAIL_DRIVER=onesignal`, `ONESIGNAL_APP_ID` and `ONESIGNAL_API_KEY`.

Make an `APP_KEY` with `node ace.js generate:key --show`, in the `build` folder,
and copy the value into the file.

| Variable                  | Needed            | Default                               | Meaning                                                                                       |
| ------------------------- | ----------------- | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| `APP_KEY`                 | yes               |                                       | Encrypts cookies. Keep it: a new one signs everyone out                                       |
| `APP_URL`                 | yes               |                                       | Public address people open, with `https://` in production. Links in mails are built from it   |
| `APP_NAME`                | no                |                                       | Name in the logs                                                                              |
| `TRUST_PROXY`             | no                | `loopback`                            | Proxies whose `X-Forwarded-For` is believed (see HTTPS and reverse proxy)                     |
| `DB_HOST`                 | yes               |                                       | PostgreSQL host                                                                               |
| `DB_PORT`                 | with PM2          | `5432` (image)                        | PostgreSQL port                                                                               |
| `DB_USER`                 | yes               |                                       | PostgreSQL user                                                                               |
| `DB_PASSWORD`             | yes               |                                       | PostgreSQL password                                                                           |
| `DB_DATABASE`             | yes               |                                       | Database name. It must already exist                                                          |
| `DB_POOL_MAX`             | no                | `5`                                   | Most connections each process (web, worker, command) opens. A whole number from 1             |
| `REDIS_HOST`              | yes               |                                       | Redis host                                                                                    |
| `REDIS_PORT`              | with PM2          | `6379` (image)                        | Redis port                                                                                    |
| `REDIS_PASSWORD`          | no                |                                       | Redis password, if it has one                                                                 |
| `REDIS_KEY_PREFIX`        | yes               |                                       | Start of every Redis key, such as `meowth:`. Each installation sharing a Redis needs its own  |
| `REDIS_DB`                | no                | `0`                                   | Database number. Does not replace the prefix: live messages ignore it (see below)             |
| `MAIL_DRIVER`             | no                | `smtp`                                | How mail is sent: `smtp` or `onesignal` (OneSignal's email API)                               |
| `ONESIGNAL_APP_ID`        | with `onesignal`  |                                       | The OneSignal app's id, a UUID                                                                |
| `ONESIGNAL_API_KEY`       | with `onesignal`  |                                       | Its REST API key. Secret                                                                      |
| `SMTP_HOST`               | see meaning       | `127.0.0.1` (Mailpit)                 | Mail server. Needed in production with `smtp`                                                 |
| `SMTP_PORT`               | see meaning       | `1026` (Mailpit)                      | Mail server port. Needed in production with `smtp`                                            |
| `SMTP_USERNAME`           | no                |                                       | Login for the mail server, if it needs one                                                    |
| `SMTP_PASSWORD`           | no                |                                       | Password for that login                                                                       |
| `SMTP_TLS`                | no                | see meaning                           | `tls`, `starttls` or `none`. Production: `tls` on port 465, else `starttls`. Elsewhere `none` |
| `MAIL_FROM_ADDRESS`       | yes in production | `meowth@localhost.test`               | Sender of every mail                                                                          |
| `MAIL_FROM_NAME`          | no                | `Meowth`                              | Sender's name                                                                                 |
| `DRIVE_DISK`              | no                | `fs`                                  | Where attached files are kept: `fs` (a folder) or `s3` (a bucket)                             |
| `ATTACHMENTS_PATH`        | with PM2          | `/var/lib/meowth/attachments` (image) | Folder of attached files with `fs`. Mount a volume there                                      |
| `S3_ENDPOINT`             | with `s3`         |                                       | Address of the S3 store, without a path. `http://` only on the same machine or Docker network |
| `S3_REGION`               | with `s3`         |                                       | Its region. SeaweedFS takes any, such as `us-east-1`                                          |
| `S3_BUCKET`               | with `s3`         |                                       | A private bucket that nothing else uses. It must already exist                                |
| `S3_ACCESS_KEY`           | with `s3`         |                                       | Access key, best one that works for this bucket only. Secret                                  |
| `S3_SECRET_KEY`           | with `s3`         |                                       | Its secret key. Secret                                                                        |
| `ATTACHMENTS_TOTAL_LIMIT` | no                | `20gb`                                | Most that all attached files may take together, with `mb` or `gb`. A number alone is refused  |
| `VAPID_PUBLIC_KEY`        | no                |                                       | Web push key. Push is off unless all three are set                                            |
| `VAPID_PRIVATE_KEY`       | no                |                                       | Web push key                                                                                  |
| `VAPID_SUBJECT`           | no                |                                       | `mailto:you@example.com` or an `https://` address                                             |
| `SESSION_DRIVER`          | with PM2          | `redis` (image)                       | Leave as it is (`memory` is for tests)                                                        |
| `LIMITER_STORE`           | with PM2          | `redis` (image)                       | Where failed sign-ins are counted. Leave as it is                                             |
| `NODE_ENV`                | with PM2          | `production` (image)                  | Leave as it is                                                                                |
| `HOST`                    | with PM2          | `0.0.0.0` (image)                     | Address the web server listens on                                                             |
| `PORT`                    | with PM2          | `3333` (image)                        | Port the web server listens on                                                                |
| `LOG_LEVEL`               | with PM2          | `info` (image)                        | `fatal`, `error`, `warn`, `info`, `debug` or `trace`                                          |
| `TZ`                      | no                | `UTC` (image)                         | Leave as it is. Days and months are always Bangladesh time                                    |

Defaults marked "(image)" come from the Docker image. With PM2 the file needs
them, apart from `NODE_ENV`, which the shell and `ecosystem.config.cjs` set. With
`DRIVE_DISK=fs`, give `ATTACHMENTS_PATH` a folder outside the releases: the default
is inside the release.

The app refuses to start when a needed variable is missing, and the error names
it. `APP_KEY`, `APP_URL`, the database, Redis and `REDIS_KEY_PREFIX` are needed
everywhere; `MAIL_FROM_ADDRESS` only in production, as are `SMTP_HOST` and
`SMTP_PORT` with `smtp`. With `onesignal`, `ONESIGNAL_APP_ID` and
`ONESIGNAL_API_KEY` are needed everywhere, and so are the five `S3_` variables with
`DRIVE_DISK=s3`.

On a Redis shared with other apps, give each its own `REDIS_DB` **and** its own
`REDIS_KEY_PREFIX`. Redis passes published messages, which carry the live alerts,
across all databases, so only the prefix keeps those apart. `REDIS_DB` must be
below the server's `databases` setting (16 unless changed): with a higher number
Redis refuses it, the app logs an error and **uses database 0**.

SMTP mail is sent encrypted in production, unless `SMTP_TLS=none`. Without
working mail nobody can confirm an address, so nobody new can use the app. Test
it after setting up: register with your own address and check that the mail
arrives.

With `onesignal`, set up and verify the sending domain at OneSignal first (DNS can
take 48 hours). Mails are then sent as HTML only, and OneSignal stores every
address written to. In the first real mail, check that the links point straight
at your `APP_URL`, whether OneSignal tracks the opening (a hidden image) and
whether it adds an unsubscribe link of its own, above all to a password reset.

For web push, make one pair of keys with `node ace.js push:keys --print`, copy
both lines into the file and add `VAPID_SUBJECT`. Do this once: after a change, every device has to subscribe
again. The web server and the worker need the same keys.

### Attached files

Receipts and documents are files, not rows of the database. By default they are
in the folder `ATTACHMENTS_PATH`.

With `DRIVE_DISK=s3` they are in a bucket of an S3 store instead. Create the bucket first, private and with a key of its own. The app starts
without the store, so attach a file and open it to check the settings. Everything but
attached files also works while the store is down. Changing `DRIVE_DISK` does not
move files that are already stored: copy them under the same names.

### Create the first users

Anyone can register at `/register` once the server runs. To make an account on the
command line, which asks for the name, email and password and counts as confirmed,
or to set a new password (this signs that person out everywhere), run in `build/`
with `ENV_PATH` and `NODE_ENV=production` set:

```sh
node ace.js user:create
node ace.js user:reset-password
```

### Upgrading from one household

The first release with households changes what people see:

- All existing data goes to a household called "Home". Its owner is the first
  user by id, and every existing user is a member.
- Accounts start private: others still see their names and expenses, but no
  balance, income, transfer or loan, and cannot use them until the owner allows it.
- The savings target becomes the first user's own.
- Everyone is signed out once. "Remember me" signs them back in.
- Tabs that were open before the upgrade must be reloaded.

### Health check

The web server answers `GET /health` without sign-in. It only means that the server
responds, not that PostgreSQL or Redis do, so that their outage does not restart the
app. The worker has no web server: `pm2 list` and its log show that it works.

### HTTPS and reverse proxy

Run the app behind a reverse proxy that provides HTTPS, and set `APP_URL` to
that public `https://` address. Cookies are only sent over HTTPS in production,
and web push and the encrypted history of the browser need HTTPS too. On the same
computer, `http://localhost:3333` works in browsers.

The proxy must:

- use HTTPS,
- leave the app's `Content-Security-Policy` header as it is, add none of its own
  and not cache pages: each answer has its own nonce,
- not compress or buffer `/__transmit/events`, the live alerts stream,
- allow uploads of up to 101 MB,
- **not write query strings to its access log.** Links in mails carry a token in
  the query string (`/verify-email/link`, `/reset-password/link` and
  `/invitation/link`).

The app only believes a proxy's `X-Forwarded-For` header from the same machine
(`TRUST_PROXY=loopback`, the default). Through a published Docker port, or from
a proxy on another machine, the proxy does not look like that, so all visitors
together count as one address. **Then everyone shares the limits**: 20 failed
sign-ins in 15 minutes, 10 registrations an hour, and those on mails. Before
opening the app to the public, add the address the proxy connects from (often the
Docker network's gateway) to `TRUST_PROXY`, such as
`TRUST_PROXY=loopback,172.18.0.1`, and restart the web server. It takes
`loopback`, `linklocal`, `uniquelocal`, single addresses and subnets, separated
by commas. Trust only that address, or visitors can fake theirs. The app refuses
to start with `true`, a number of hops or anything it cannot read.

### Docker, not used in production

The Dockerfile builds one image for both, as an alternative to PM2. The settings
are the same, in a file such as `~/meowth.env` passed with `--env-file`. Docker
takes each line as it is: no quotes, and `${HOST}` is not expanded. Inside a
container `127.0.0.1` is the container itself, so if PostgreSQL and Redis run in
Docker, add `--network <their network>` to every command and use their service
names as the hosts.

**Always mount a named volume** at `/var/lib/meowth/attachments`, as below.
Without one, Docker makes a nameless volume, and a new container does not get the
old one's files. A folder of the host also works, if user id 1000 can write to it.

```sh
docker build -t meowth .
docker run --rm --env-file ~/meowth.env meowth node ace.js migration:run --force

docker run -d --name meowth-web --restart unless-stopped --env-file ~/meowth.env \
  -p 127.0.0.1:3333:3333 -v meowth_attachments:/var/lib/meowth/attachments meowth

docker run -d --name meowth-worker --restart unless-stopped --no-healthcheck \
  --env-file ~/meowth.env meowth node ace.js worker
```

Other commands, such as `node ace.js user:create`, go in the same `docker run`
with `--rm -it`. The image checks `/health` itself.

Stop them with `docker stop -t 25`: they may take up to 18 seconds to answer open
requests and send mails that are on their way, and Docker's 10 would cut that off.
Ctrl-C does not stop a web server started without `-d`.

To upgrade, back up the database, build, stop both with `docker stop -t 25`, run the
migrations, remove them with `docker rm meowth-web` and `docker rm -v
meowth-worker`, and run both again. The named volume keeps the files.

### Backups

Back up both the database (`pg_dump`) and the attached files, and keep a copy of the
settings file. A backup of only one of them does not match the other. The files are
in `ATTACHMENTS_PATH` (the `meowth_attachments` volume with Docker), or with
`DRIVE_DISK=s3` in the bucket.

Take the database **first** and the files right after it. Files are stored before
their entry and removed after it, so the copy then has every file that the database
knows, unless it was deleted in between.

After restoring, and now and then otherwise, this lists the files that the database
does not know, and the attachments whose file is missing:

```sh
node ace.js attachments:orphans
```

Run it in `build/` like the commands above. It removes nothing without `--delete`,
and then only files older than a day. Read the database and store it prints first. **Do not
use `--delete` while the database is older than the files**, as after restoring an
older backup: the newer files would be lost for good. With Docker, mount the volume
of the files as for the web server.
