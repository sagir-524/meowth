# Handoff: from finished to live

Input for a planning session. Written on 2026-12-28, after the branch `households` was merged into `main`. Nothing is pushed. It says what is left before the app can be public, what is known to be missing, and what to know before planning three additions: OneSignal, object storage and PM2.

Nothing here is built yet. "Checked" means read in the code or tested, "Docs" means taken from the provider's documentation (links at the end), and "Open" means that it still has to be found out.

## Where things stand

- Registration, households, invitations, private accounts with rights, household and personal costs and "Who paid" are done. The rules they follow are in `docs/PLAN.md`.
- 832 unit and 771 functional tests pass. Upgrading a database from before households kept every balance and entry.
- The Docker image was built and run. Mail was only tested with Mailpit.
- Never tested: a real mail server, HTTPS behind a real proxy, real push services with this version, a real phone, a screen reader.
- The code rules are in `CLAUDE.md` and `docs/guide/`.

## Decisions to make first

| #   | Question                                                                                                                                              | Recommendation                                                                                             |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | Which object store? MinIO's free edition is archived and gets no security fixes                                                                       | Write the code for the S3 API, so that the server can be swapped, and run a maintained store in production |
| 2   | Does OneSignal carry web push as well as mail? The app has its own web push already, whose text the push services cannot read. OneSignal would see it | If yes, decide whether alerts keep amounts and names, or only say "Open Meowth"                            |
| 3   | PM2 on the host, or the Docker image?                                                                                                                 | PM2 as asked. Then say in the README which way is supported, and whether the Dockerfile stays              |
| 4   | Do PostgreSQL, Redis and the object store run on the same 2-core machine?                                                                             | Elsewhere if possible. It decides whether two web processes make sense                                     |
| 5   | How much may one person or household store?                                                                                                           | Needs a number, such as 500 MB for each household                                                          |

## Before going public

1. **Back up first.** The upgrade moves all data into a household called "Home", owned by the first user by id, who also gets the savings target. All accounts become private, so owners have to share them again. Everyone is signed out once.
2. **Working mail.** Without it nobody can confirm an address, so nobody new gets in. Production does not start without `SMTP_HOST`, `SMTP_PORT` and `MAIL_FROM_ADDRESS` (`start/env.ts`), which has to change with OneSignal.
3. **`APP_URL`** must be the public `https://` address. Links in mails are made from it.
4. **`TRUST_PROXY`** (`http.trustProxy`) is `loopback` by default: only a proxy on the same machine is trusted. That is right for PM2 with nginx or Caddy on the same host. For any other layout, list the proxy there, or all visitors share the same rate limits.
5. **The reverse proxy** must use HTTPS, not buffer or compress `/__transmit/events`, allow uploads of 101 MB, and **not write query strings to its access log**, because the links in mails carry tokens there.
6. **Reload open tabs** after the upgrade. Older ones are refused when they save.

## Known limits

Most important first.

| Limit                                                                                 | What is there now                                                                                                                                                         | To plan                                                                                                                                                                  |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **No storage limit**                                                                  | 10 MB for a file and 10 files for an entry, but any number of entries and no limit on uploads over time. A stranger could fill the disk                                   | A quota and a rate limit. `attachments` has `size` and `uploaded_by`, and its household comes from the entry. Check the quota under a lock, inside `saveWithAttachments` |
| **No limit on households** or accounts for a person                                   | Anyone can create as many as they like                                                                                                                                    | A maximum in `createHousehold` and `createAccount`                                                                                                                       |
| **Nobody can leave** a household, be removed, pass on ownership or delete a household | Entries, loans and scheduled costs refer to `household_members` with `on delete restrict`, so removing a member who has any is refused by PostgreSQL                      | Needs its own design: what happens to their entries and accounts. A "former member" state is likely simpler than deleting                                                |
| **Nobody can delete their account**                                                   | Same reason. May be a legal need, and there are no terms or privacy pages                                                                                                 | Plan with the above                                                                                                                                                      |
| **No Content-Security-Policy**                                                        | Off in `config/shield.ts`. No hole was found; this would be a second line of defence                                                                                      | Do it after OneSignal, whose script it has to allow. `inertia_layout.edge` has an inline script                                                                          |
| **Mails can be lost on a restart**                                                    | `sendMail` and `afterAnswer` work in memory, and the web server does not wait for them when it stops. Mails are never retried                                             | Wait for both when the app terminates, or send through the queue. Matters more with frequent `pm2 reload`                                                                |
| **Reset mails can be used up**                                                        | Someone can ask for 10 a day for another person's address, which blocks that person's own requests for up to a day                                                        | Accept, or limit differently for each network                                                                                                                            |
| Small leaks between members                                                           | "Manage" without "See balance" tells whether an account is at zero, as only an empty one can be archived. Deleting a category tells that it has entries, even hidden ones | Accept, or change the messages                                                                                                                                           |
| Sign-in limits count whole IPv6 addresses                                             | Other limits count a `/64`                                                                                                                                                | Use `clientNetwork` in `login_throttle.ts`                                                                                                                               |
| Left out on purpose                                                                   | No captcha on registration. An account's name cannot be hidden from one household. An entry cannot be moved to another household                                          | Only if they turn out to be needed                                                                                                                                       |
| Smaller                                                                               | Logout leaves Inertia's history in the browser. Tests can fail when they run across midnight in Dhaka. No test covers the invitation sweep in `commands/worker.ts`        |                                                                                                                                                                          |

## Plan input: OneSignal

Wanted: web push, and email in production. Mail stays on Mailpit locally.

### Email

**How it is now (checked).** Every mail is a class in `app/mails/`, sent with `sendMail` (`app/services/mails.ts`) through `@adonisjs/mail`. There are three: confirm an address, reset a password, invitation.

**Suggested way.** Write a transport for `@adonisjs/mail` that calls OneSignal's API, and choose it by an environment variable. Mail classes, views and tests stay as they are, and Mailpit stays the local default. The package has no OneSignal transport of its own (checked).

**Must hold**

- **Turn click tracking off for every mail**: `disable_email_click_tracking: true`. It is on by default and rewrites links (docs), so tokens for passwords would pass through a tracking address.
- Send confirmations and resets with `include_unsubscribed: true` (docs), or someone who once unsubscribed can never get back in. Decide separately for invitations, which go to strangers.
- Use `idempotency_key` (docs), which makes it safe to retry.
- Log failures without the address, as `sendMail` does now.
- Keep the REST key in `Env.schema.secret`, never in a prop or a log.

**Change with it**

- `start/env.ts`: SMTP variables are needed only for the SMTP transport, and the OneSignal ones only for theirs. Also `.env.example`, the README's table and `docs/guide/accounts-and-email.md`.
- A sending domain with DNS records at OneSignal. Allow up to 48 hours for DNS.

**Open**

- Whether a plain-text version can be sent with the HTML one.
- Whether a mail to a new address stores it at OneSignal as a contact. That would include invited people who never signed up, and belongs in a privacy page.
- Limits: the free plan has 10,000 mails a month (docs). Check the current price.

### Web push

**How it is now (checked).** The app sends web push itself, with VAPID keys and the `web-push` package: `push_subscriptions.ts`, `push_delivery.ts`, `push_keys.ts`, `inertia/lib/push.ts`, `public/sw.js`, and the tables `push_subscriptions` and `push_deliveries`. It costs nothing and has no subscriber limit.

**What changes for people**

- Subscriptions cannot be imported. People on the same address are added on their next visit, without a new prompt, once the old service worker is out of the way (docs).
- Alert text is encrypted for the device today. OneSignal would receive amounts, category names and household names in readable form.

**Must hold.** The current code does all of this, so each point needs an answer and a test:

- Only the recipients of an alert get it, with words for each person (`alertMessages`).
- **Nobody may subscribe as someone else.** User ids are numbers in order, so use OneSignal's identity verification: the server signs a JWT, and the browser passes it to `OneSignal.login(externalId, jwt)`. Without it any browser can claim any id (docs).
- Push stops on logout, when someone else signs in on that browser, and on a password reset, which has to work without the browser's help.
- Alerts are dropped when too old, when an invitation was answered, and when the right to see a card has ended (`onlyWanted`). So keep the check just before sending.
- A repeat replaces the first notification and does not add one.
- A failure is retried from the database (`push_deliveries`), also after a restart.

**Suggested way.** Keep `push_deliveries` with its sweep and checks, and replace only the last step (`send` in `push_delivery.ts`). It would hold a row for each person rather than each device.

**Watch out for**

- Two service workers at `/` conflict. OneSignal advises a folder such as `/push/onesignal/` (docs). New files in `public/` need their path in `config/static.ts`.
- `/sw.js` has to be unregistered on devices that have it, so keep serving a version that ends itself.
- The free plan reaches 10,000 web push subscribers for each send (docs).

**Open:** how the JWT is signed; how expiry and replacing are set for web push; what push does in local development (a second OneSignal app for `localhost`, or off).

## Plan input: object storage (MinIO)

**Read this first.** MinIO's free edition no longer gets updates. Ready-made images and binaries ended in October 2025, it went into maintenance mode in December 2025, and the repository was archived in 2026. Published security problems stay open in it. Options:

| Option                                                 | For                                             | Against                                                            |
| ------------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------ |
| Garage or SeaweedFS, on your own server                | Maintained, S3 API                              | Try both with this app first                                       |
| A hosted S3 service, such as Cloudflare R2 or AWS S3   | No server to look after, no load on the 2 cores | Costs, and files leave your server                                 |
| MinIO, built from source or from a third party's image | What you asked for                              | No fixes from the project. If used, keep it off the public network |

**How it is now (checked).** Only `app/services/attachments.ts` stores, reads and removes files, on the local disk under `ATTACHMENTS_PATH`. Names are random UUIDs in `attachments.storage_path`. So the change stays in one service.

**Suggested way.** `@adonisjs/drive` 4 supports AdonisJS 7. It needs `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`. These are new dependencies to approve. Keep the local disk as a second driver. MinIO needs path-style addresses (`forcePathStyle: true`); confirm that Drive 4 passes this on.

**Must hold**

- **Serve files through `GET /attachments/:id`, not with signed links.** That route checks the household and the rights, and sends the sandbox policy and `no-store`. A signed link works for anyone who has it.
- The bucket is private, and its key may only use that bucket.
- A file is stored before the database commit and removed if that fails. A deleted one is removed after the commit. With a network in between, more can fail, so plan a job that finds files without a row.
- The type still comes from the content (`file_type.ts`), before anything is stored.
- The quota from "Known limits" fits here.

**Also plan**

- Copying the existing files. The keys can stay the same, so no row has to change.
- A local store in `compose.yaml` on free loopback ports. **Not 5432 or 6379**, which belong to other software on the development machine.
- Tests: `tests/suite_env.ts` gives each suite its own folder now.
- Backups of the database and the bucket together. The README describes a volume.
- `/tmp` still needs room: uploads of up to 101 MB are written there first.

## Plan input: PM2 on 2 cores

**Suggested layout**

| Process                          | Mode    | Count | Why                                                  |
| -------------------------------- | ------- | ----- | ---------------------------------------------------- |
| `meowth-web`: `bin/server.js`    | cluster | 2     | One for each core, and `pm2 reload` without a gap    |
| `meowth-worker`: `ace.js worker` | fork    | 1     | Mostly waits. More would only repeat the same sweeps |

If PostgreSQL, Redis and the object store share the machine, measure with one web process as well: three busy processes and a database compete for two cores.

**Ready for it (checked in the code, not tried with PM2)**

- Sessions, rate limits and the queue are in Redis, so any process can answer any request.
- Live alerts work across processes: Transmit passes subscriptions and messages on through Redis.
- `bin/server.js` and `ace.js` stop cleanly on PM2's `SIGINT`.

**To fix first**

- **Logout does not end live streams in the other web process.** `closeStreamsOf` (`app/services/live_streams.ts`) knows only its own, and the check every 30 seconds looks only for a changed password. After a logout, an open stream there could go on getting alerts. Send it to all processes through Redis.
- **Mails in memory on a reload**, see "Known limits".

**For the configuration**

- Name it `ecosystem.config.cjs`, because `package.json` has `"type": "module"`.
- Run from `build/`, after `npm ci --omit=dev` there.
- Keep secrets out of the committed file. AdonisJS reads a `.env` from the app folder, or from the folder named in `ENV_PATH`, so it can stay outside `build/`. The web server and worker need the same values.
- Set `ATTACHMENTS_PATH`, while files are on disk, to an absolute path outside `build/`, which each build replaces.
- Do not set `wait_ready` without a change: PM2 waits for the message `ready`, and AdonisJS sends a different one. In cluster mode PM2 already waits until the port is open.
- Set `kill_timeout` to about 20 seconds for the worker, as one push may take 10. PM2's default is far shorter.
- Set `max_memory_restart` from measured use.
- Set up `pm2 startup` and `pm2 save` for reboots, and rotate logs. They are JSON lines on stdout.
- `HOST=127.0.0.1`, so that only the proxy reaches the app.

**Releasing.** Build in a new folder, back up, migrate, switch, reload. A reload runs old and new code at once for a moment, so a migration that breaks the old code needs a short stop. The upgrade to this version is one of those.

**Try before relying on it:** `pm2 reload` while a live stream is open, a restart of the machine, Redis going away and coming back, and the worker being stopped during a push.

## Suggested order

1. Decide the five questions above.
2. Quota, upload rate limit and a maximum of households. Small, and they close the biggest risk.
3. PM2, with the two fixes it needs, on a test server with HTTPS. This gives a place to try the rest.
4. Email through OneSignal. Without mail nobody can join, though any SMTP server works with the code as it is.
5. Object storage, and copying the files.
6. Web push through OneSignal, if decision 2 says so. The current push works until then.
7. Content-Security-Policy.
8. Leaving a household and deleting an account, with terms and privacy pages.

Opening to the public needs 1 to 4. If the first real files should already be in the object store, do 5 before opening too.

## Sources

Looked up on 2026-12-28 through search results, not read in full. Check them again when planning.

- OneSignal: [email API](https://documentation.onesignal.com/reference/email), [transactional mail](https://documentation.onesignal.com/docs/en/setup-transactional-emails), [links and tracking](https://documentation.onesignal.com/docs/en/links), [identity verification](https://documentation.onesignal.com/docs/en/identity-verification), [service worker](https://documentation.onesignal.com/docs/en/onesignal-service-worker), [migrating](https://documentation.onesignal.com/docs/en/migrating-to-onesignal), [billing](https://documentation.onesignal.com/docs/en/billing-faq)
- MinIO: [repository](https://github.com/minio/minio), [end of life, by Docker](https://www.docker.com/blog/minio-end-of-life-how-to-stay-patched-and-audit-ready-with-docker-els/), [alternatives, by InfoQ](https://infoq.com/news/2025/12/minio-s3-api-alternatives/)
- AdonisJS: [Drive](https://docs.adonisjs.com/guides/digging-deeper/drive)
- PM2: [cluster mode](https://pm2.keymetrics.io/docs/usage/cluster-mode/), [graceful start and stop](https://pm2.keymetrics.io/docs/usage/signals-clean-restart/)
