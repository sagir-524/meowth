# Launch plan

Made on 2026-12-28. **Phases 1 to 7 are built**, and phase 8 needs the server. The text below is the plan as it was made. Where it differs from [PLAN.md](PLAN.md) or `docs/guide/`, those are right. What is left is in [HANDOFF.md](HANDOFF.md).

## Decided

| Question          | Decision                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| File storage      | SeaweedFS through the S3 API, with a bucket for each app. The local disk stays as a second driver                          |
| OneSignal         | Email only. Web push stays as it is, so alert text stays encrypted and nothing has to move                                 |
| Running the app   | PM2 on the VPS: 4 cores, 8 GB of memory, 75 GB of disk, shared with other apps later                                       |
| Services          | PostgreSQL, Redis, SeaweedFS and backups in Docker on the same VPS, shared by all apps. Managed ones only once needed      |
| Infrastructure    | **Not in this repository.** A separate project sets it up. This plan only says what the app needs from it (see the end)    |
| Address           | A subdomain at first                                                                                                       |
| Storage limit     | 500 MB for each household                                                                                                  |
| Leaving, deleting | Before launch, with terms and privacy pages                                                                                |
| Existing data     | May be wiped. The development database has no users, entries or files now, so there is nothing to back up, copy or upgrade |

## Order

| Phase | What                                         | Needs                               |
| ----- | -------------------------------------------- | ----------------------------------- |
| 1     | Limits against abuse                         | Nothing                             |
| 2     | Ready for several processes and shared Redis | Nothing                             |
| 3     | Email through OneSignal                      | An account, only for the last check |
| 4     | Files in SeaweedFS                           | Phase 1                             |
| 5     | Leaving, removing, deleting                  | Phase 1                             |
| 6     | Terms, privacy and Content-Security-Policy   | Phases 3 and 5, and your texts      |
| 7     | PM2 files and release steps                  | Phase 2                             |
| 8     | Try it on the VPS, then open                 | The infrastructure project          |

Phases 1 to 7 need no server. Each is its own branch, ends with `npm run lint`, `npm run typecheck` and `npm test` passing, and corrects the guides and `docs/PLAN.md` that it changes.

## Phase 1: limits against abuse

- **500 MB for each household.** In `saveWithAttachments`, once the entry is written and old files are removed, take a lock for the household and add up `attachments.size` through `transactions.household_id`. The lock comes last in the lock order; add it to `docs/guide/ledger.md`. The refusal is a normal message on the files field.
- **A limit for the whole app**, `ATTACHMENTS_TOTAL_LIMIT`, 20 GB by default. Without it, many small sign-ups could still fill a disk that other apps share. Its message does not say how much others use.
- **Uploads for each person:** 60 requests with files an hour and 300 a day, counted with `countTowards` in the `entryUploads` middleware before the body is read.
- **5 households that a person created** and **50 accounts for each person**, archived ones included. Checked in `createHousehold` and `createAccount`, after locking the person's row.
- **Sign-in limits** count an IPv6 `/64` as one address, with `clientNetwork` in `login_throttle.ts`, also in `forgetFailedLogins`.
- Show the storage used on `/household`. The figure covers files that a member may not see, so show it to the owner only, and as a rounded share.

**Tests:** two uploads at once cannot pass the limit together; replacing a file at the limit works; deleting frees space; a refused upload leaves no file.

## Phase 2: several processes and shared Redis

- **`REDIS_DB`** in `start/env.ts`, 0 by default, used in `config/redis.ts` and `config/transmit.ts`, which both have `db: 0` written in. Sessions, limits and jobs follow the first. Redis messages ignore database numbers, so each app **also** needs its own `REDIS_KEY_PREFIX`.
- **Logout ends live streams everywhere.** `closeStreamsOf` publishes the person's id on a channel with the key prefix, and every web process closes its own streams. If Redis is down, it still closes those of its own process. This also makes a password reset from the command line act at once.
- **No mails lost on a reload.** When the app stops, wait for `mailsSettled` and `laterWorkSettled` before the database closes, for 15 seconds at most.
- **`DB_POOL_MAX`**, 5 by default. Nothing is set now, so each process may open 10 connections, and PostgreSQL's usual 100 are shared by all apps.
- **`TRUST_PROXY`**, `loopback` by default, for `http.trustProxy`. A reverse proxy in Docker does not look like the same machine, and then all visitors would share one rate limit. `true` is refused.

**Tests:** two app processes on one Redis: log out through one, and the stream on the other ends. Stop a process with a mail on its way, and the mail still arrives.

## Phase 3: email through OneSignal

Mailpit stays for development.

- `MAIL_DRIVER` is `smtp` (the default) or `onesignal`. `start/env.ts` asks for the SMTP variables only with the first, and for `ONESIGNAL_APP_ID` and `ONESIGNAL_API_KEY` (a secret) only with the second. `MAIL_FROM_ADDRESS` is needed in production with both.
- A transport for `@adonisjs/mail` that posts to `https://api.onesignal.com/notifications?c=email` with `Authorization: Key …`, `email_to`, `email_subject`, `email_body` and the sender. No new package.
- **Every mail** has `disable_email_click_tracking: true`, or links with password tokens would go through a tracking address.
- `include_unsubscribed: true` for confirming an address and resetting a password. **Not for invitations**, so that a stranger who unsubscribed stays unsubscribed.
- **HTTP 200 can mean that nothing was sent**: `id` is then empty. That counts as a failure.
- Up to 3 tries within the 15 seconds of phase 2, for no answer, 429 and 503, with one `idempotency_key` for each mail. Mails are not put in the queue, because their links would then be stored in Redis in readable form.
- Failures are logged without the address or OneSignal's text, which can have the address in it.

**Accept or check**

- OneSignal's API has no field for a plain-text version or for our `Auto-Submitted` header. Mails would be sent as HTML only.
- OneSignal **stores every address** we write to, invited strangers included. Phase 5 deletes it with the account, and the privacy page says so.
- Its documentation does not say whether the opening of a mail can go untracked, or whether it adds an unsubscribe link by itself. Look at a real mail before launch.
- Any SMTP server works with the code as it is, keeps the plain text, and stays available as a fallback through `MAIL_DRIVER`.

**Tests:** a fake OneSignal server for success, the empty `id`, 429, 503 and no answer. Then one real mail of each kind.

## Phase 4: files in SeaweedFS

**Approved:** `@adonisjs/drive` 4, `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`. Drive requires the third, though we make no signed links. Drive 4 takes AdonisJS 7, passes `forcePathStyle` on, and can turn off ACLs (checked in the package).

- `DRIVE_DISK` is `fs` (the default) or `s3`. With `s3` it needs `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`. Path-style addresses on, ACLs off.
- Only `app/services/attachments.ts` changes. Names stay random UUIDs, so rows stay as they are.
- Files still go through `GET /attachments/:id`, which checks rights. **No signed links.**
- The order stays: store, commit, then remove. Set a time limit for the store, so that one that hangs does not hold a request.
- If the store is down, opening a file or saving an entry with one says so. Everything else works.
- `node ace attachments:orphans` lists files without a row that are older than a day, and removes them only with `--delete`. It is not automatic: run with the wrong database, it would delete every file.
- `compose.yaml` gets a SeaweedFS for development on a free loopback port, with a fixed version. This is only the local test service.

**Try early:** put, read, list and delete against SeaweedFS with the current AWS SDK. Newer versions add checksums that some S3 servers refuse; there is a setting to send them only when required.

**Tests:** the existing ones stay on `fs`. A small set runs against SeaweedFS: store, open, remove, a missing file, the store being down, and a failed commit that leaves nothing behind.

## Phase 5: leaving, removing, deleting

The largest phase, because it touches the rules about who sees what. Its rules go into `docs/PLAN.md` first.

### Former members

`household_members` gets `left_at`. The row stays, so entries, loans and scheduled costs keep pointing at a real member, and what was spent in past months does not change. Everything that asks "who is a member" must leave former ones out: `memberIds`, `isMember`, `findMemberIds`, `householdsOf`, alerts and rights.

| When someone leaves or is removed | Proposed                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Their past expenses               | Stay in the household's lists, limits, reports and "Who paid", with their name and "former member"       |
| Their accounts                    | Leave with them, balances unchanged. The household can no longer choose them                             |
| Rights on accounts                | Deleted in both directions, and not restored if they return                                              |
| Entries on their accounts         | Nobody left in the household can change them. They themselves see them as "Other household"              |
| Scheduled costs                   | Theirs stay. One set to their account loses that account, and none count in their Safe to spend any more |
| Loans they added                  | Stay visible to them alone if no remaining member can see one of its accounts                            |
| Invitations                       | An owner who is removed cannot exist: the owner has to pass on ownership first                           |
| Coming back                       | By a new invitation, which clears `left_at`                                                              |

Loans need one new thing: a former member has no page for that household, so before leaving, the app lists open loans that they would lose sight of.

- **Leave:** any member but the owner. **Remove:** the owner. **Pass on ownership:** the owner, to a current member.
- **Delete a household:** the owner, by typing its name. Its entries go, so **balances of members' accounts change**. Allowed only when no other current member is left, or everyone else would lose their records. **Balances of former members must not change**: what is deleted from their accounts is added to the opening balance.

### Deleting an account

Needs the password. Someone who owns a household with other members has to pass it on first. In one transaction:

1. Households where they are the only one left are deleted, with their files.
2. They leave the others, by the rules above.
3. Sessions, tokens, devices, savings target and their notifications are deleted. Invitations that they did not answer stay, or whoever sent one would see that the address had an account.
4. Entries that no remaining member can see are deleted with their files. Shared expenses, and transfers that touch someone else's account, stay.
5. The `users` row stays without the person: "Deleted person", no real address, no usable password. Their accounts lose their names. The address can register again.
6. After the commit: files are removed, live streams end, and OneSignal is asked to delete the address. If that last step fails, the worker tries again.

**Tests:** new cases in the isolation and privacy tests for every route; a former member gets the same answers as a stranger; other people's balances and past reports are the same before and after; an old session, "Remember me", push and live stream all stop.

## Phase 6: terms, privacy, Content-Security-Policy

- `/terms` and `/privacy`, open to everyone and linked from registration. I can draft what the app stores, who receives it (OneSignal, and the push services of browsers) and how to delete it. **You have to supply** the operator's name, a contact address and the applicable law, and should have the texts checked.
- Content-Security-Policy, with a nonce for the script in `inertia_layout.edge` and for Vite's. Only report at first, then enforce once a walk through every page in a browser shows nothing (there are no browser tests yet). Attachments keep their own stricter policy. Without OneSignal's script, no other site has to be allowed.

## Phase 7: PM2 files and release steps

- `ecosystem.config.cjs`: `meowth-web` in cluster mode with **2** processes, and `meowth-worker` in fork mode with 1. That leaves room on the 4 cores for the services and other apps. The number comes from a variable.
- `kill_timeout` of 25 seconds for both: a stop takes up to 15 seconds for work and 3 for closing. `max_memory_restart` comes from measured use. No `wait_ready`, but a `listen_timeout` of 30 seconds, as PM2's 3 stop the old process before a slow new one listens.
- Secrets stay outside the repository, in a folder named by `ENV_PATH`, the same for web, worker and commands.
- A release goes in a folder of its own: install, build, migrate, switch, reload the web processes and the worker, then ask `/health`. To go back, switch to the previous folder. A migration that breaks the running version needs a short stop.
- The README describes PM2 as the supported way. The Dockerfile stays, marked as an alternative that is not used in production.

**Try locally:** reload with a live stream open and a mail on its way, Redis stopping and returning, and the worker stopped during a push.

## Phase 8: on the VPS

1. Infrastructure ready, by the list below. DNS for the subdomain, and OneSignal's records for the sending domain, which can take 48 hours.
2. First release on an empty database, with new `APP_KEY` and VAPID keys. Keep a copy of both somewhere safe: a new VAPID key means that everyone has to turn notifications on again.
3. Check, with real devices:
   - registration, confirmation, reset and invitation mails in Gmail and Outlook, and where their links lead
   - push on Android, and on an iPhone from the Home Screen
   - live alerts through the proxy, a 10 MB photo, and ten files at once
   - that the app sees visitors' own addresses, not the proxy's
   - a screen reader on sign-in and on the entry form
   - a restart of the VPS, and a reload while in use
4. **Restore a backup** into an empty database and bucket, and open an entry with a file.
5. Open registration.

**Moving to a domain of its own later** signs everyone out, and everyone has to turn notifications on again. If that domain is likely, choose it before launch.

## What the infrastructure project has to provide

| Part          | Needed                                                                                                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All services  | Ports published on `127.0.0.1` only, because Docker's published ports get past `ufw`. A memory limit for each container                                                                                                       |
| PostgreSQL 17 | A database and a user for each app, who cannot reach the others. Enough connections: 5 for each process, twice that during a release                                                                                          |
| Redis 8       | A database number and key prefix for each app, a password, `appendonly yes` and **`maxmemory-policy noeviction`**, as it holds sessions and jobs. Numbers do not keep apps apart: any app with the password can read them all |
| SeaweedFS     | A private bucket for each app, with a key that works only there. The admin page and WebDAV closed, as they have no password by default                                                                                        |
| Reverse proxy | HTTPS for the subdomain. No buffering or compression of `/__transmit/events`, uploads of 101 MB, `X-Forwarded-For`, and **no query strings in its log**, as links in mails carry tokens there                                 |
| Backups       | Database first, then bucket, daily, **copied off the VPS** and encrypted. A copy on the same disk does not survive losing it. An alert when one fails                                                                         |
| Host          | Node 24, PM2 with `pm2 startup` and `pm2 save`, log rotation, outgoing HTTPS for OneSignal and push, and room in `/tmp` for uploads                                                                                           |

A proxy on the host itself is simplest. One in Docker needs `HOST` set to an address that it can reach, and its network in `TRUST_PROXY`.

## Left as it is

Reset mails that someone else can use up, the two small leaks between members, no captcha, and the names of accounts. See "Known limits" in the handoff. Look at registrations again after the first weeks.

## Answered on 2026-12-28

- The three packages of phase 4 are approved.
- Past expenses of a former member stay in the household, with their name.
- A household can be deleted only by its owner, once every other current member has left.
- Still needed for phase 6: the operator's name, a contact address and the applicable law.
