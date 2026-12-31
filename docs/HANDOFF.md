# What is left before launch

The app is built, but has never run on a server. This lists only what is still open: remove a point once it is done, and this file when nothing is left. What the app does is in [PLAN.md](PLAN.md), how it works in `docs/guide/`, and how to run it in the [README](../README.md) and [operations.md](guide/operations.md).

**Never tried:** the real OneSignal, HTTPS behind a real proxy, real push services with this version, Firefox and Safari, a real phone, a screen reader, a restart of the machine, and restoring a backup. There are no automatic browser tests.

## Before the first release

1. **Be sure of the address.** It is set up as `meowth.fatnerd.dev`. Moving to another domain later signs everyone out, and everyone has to turn notifications on again. If a domain of its own is likely, choose it before launch.
2. **Infrastructure**, a project of its own. It is written, but has not run on the server yet, and has no backups. What the app needs from it is below.
3. **Mail.** It starts with Gmail's SMTP server, which takes about 500 mails a day; OneSignal is described below. Without working mail nobody new gets in.
4. **Fill in the terms and the privacy page.** `node ace legal:gaps` lists what only the operator knows; fill it in `app/services/system/legal.ts`. Then have both texts (`inertia/pages/legal/`) checked by someone with legal knowledge. They are a draft, not legal advice.
5. **Make the texts true of what is launched.** The privacy page says that mails go through OneSignal and that it is asked to forget the address of a deleted login (`MAIL_DRIVER=onesignal`; change both for SMTP). Set the web server's logging as the filled-in text says.

## What the infrastructure has to provide

One VPS (4 cores, 8 GB of memory, 75 GB of disk), shared with other apps later. The services and the app run there in Docker.

| Part          | Needed                                                                                                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All services  | Ports published on `127.0.0.1` only, because Docker's published ports get past `ufw`. A memory limit for each container                                                                                                       |
| PostgreSQL 17 | A database and a user for each app, who cannot reach the others. Enough connections: 5 for each process, twice that during a release                                                                                          |
| Redis 8       | A database number and key prefix for each app, a password, `appendonly yes` and **`maxmemory-policy noeviction`**, as it holds sessions and jobs. Numbers do not keep apps apart: any app with the password can read them all |
| SeaweedFS     | A private bucket for each app, with a key that works only there and may list it. The admin page and WebDAV closed, as they have no password by default                                                                        |
| Reverse proxy | HTTPS, `X-Forwarded-For`, and the rest of what the README asks for under "HTTPS and reverse proxy", above all **no query strings in its log**                                                                                 |
| Backups       | Database first, then bucket, daily, **copied off the VPS** and encrypted. A copy on the same disk does not survive losing it. An alert when one fails                                                                         |
| Host          | Docker, log rotation, outgoing SMTP for mail and HTTPS for push, and room on the disk for uploads                                                                                                                             |

Caddy runs in Docker with a fixed address, which is in `TRUST_PROXY`.

## OneSignal

It sends mail only. Web push stays with the app's own keys, so that alert text is readable only on the device. Any SMTP server also works, with `MAIL_DRIVER=smtp`.

- An account, the app id and REST key, and a sending domain with DNS records at OneSignal are needed. Allow up to 48 hours for DNS.
- Send one real mail of each kind. Check that links are not rewritten, whether opening is tracked, whether an unsubscribe link is added, and that the HTML looks right.
- **Try that OneSignal really forgets an address** (`app/services/mail/onesignal_forget.ts`). It documents no way to delete by address, so the app gives the address to a new user of its own and deletes that one. Send a mail to a test address, delete the login that has it, and look in OneSignal's list after some minutes. If the address is still there, the first request did not move it to the new user, and that file needs another way. Also see what the first request answers for an address that is there already, whether the address can get mail again after registering anew, and that both requests work with the key that sends mails.
- The free plan had 10,000 mails a month when this was looked up. Check the current limits.

## The first release

1. Release as [operations.md](guide/operations.md) says, on an empty database, with a new `APP_KEY` and new VAPID keys. Keep a copy of both somewhere safe: with new VAPID keys, everyone has to turn notifications on again.
2. Check, with real devices:
   - registration, confirmation, reset and invitation mails in Gmail and Outlook, and where their links lead
   - push on Android, and on an iPhone from the Home Screen
   - live alerts through the proxy, a 10 MB photo, and ten files at once
   - that the app sees visitors' own addresses, not the proxy's
   - Firefox and Safari
   - a screen reader on sign-in and on the entry form
   - a restart of the VPS, and a reload while in use
3. **Restore a backup** into an empty database and bucket, and open an entry with a file.
4. Open registration. Look at the registrations again after the first weeks, as there is no captcha.

## Known limits

Most important first.

| Limit                                    | What is there now                                                                                                                                                         | To plan                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Saved alerts name a former member as any | The words of a limit alert are kept as they were, without "former member"                                                                                                 | Accept, or mark them when they are shown      |
| **Reset mails can be used up**           | Someone can ask for 10 a day for another person's address, which blocks that person's own requests for up to a day                                                        | Accept, or limit differently for each network |
| Small leaks between members              | "Manage" without "See balance" tells whether an account is at zero, as only an empty one can be archived. Deleting a category tells that it has entries, even hidden ones | Accept, or change the messages                |
| Left out on purpose                      | No captcha on registration. An account's name cannot be hidden from one household. An entry cannot be moved to another household                                          | Only if they turn out to be needed            |
| Smaller                                  | Logout leaves Inertia's history in the browser. Tests can fail when they run across midnight in Dhaka.                                                                    |                                               |

- A dialog for removing or passing on that is open while the person leaves stays open, and pressing its button then says that they are not in the household.
- A web process that is stopped moments after it started, on a busy machine, can end with an error about a closed connection. Nothing is lost by it.
