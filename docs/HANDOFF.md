# Handoff: from built to live

Written on 2026-12-28. Phases 1 to 7 of [LAUNCH_PLAN.md](LAUNCH_PLAN.md) are built and in the local `main`. Nothing is pushed. This says what is left before strangers can use the app, and what is known to be missing. How each part works is in `docs/guide/`, and the rules are in [PLAN.md](PLAN.md).

## Where things stand

- 1,272 unit and 967 functional tests pass, with lint and both type checks. There are no automatic browser tests.
- The production build was used in Chrome on a development machine, with two web processes and a worker under PM2, an empty database, files in SeaweedFS, mails in Mailpit and the Content-Security-Policy in force: registering, confirming, creating a household, inviting, accepting, an entry with a photo, leaving, and deleting the login. The balance and report of the person who stayed did not change, and the database had no trace of the name or address of the one who went. A reload answered every request.
- **Never tried:** the real OneSignal, HTTPS behind a real proxy, real push services with this version, Firefox and Safari, a real phone, a screen reader, a restart of the machine, and restoring a backup.

## Before going public

1. **Infrastructure**, which is a project of its own. What the app needs from it is at the end of [LAUNCH_PLAN.md](LAUNCH_PLAN.md), and the first release on the VPS is its phase 8.
2. **Working mail.** Without it nobody can confirm an address, so nobody new gets in. Production does not start without `MAIL_FROM_ADDRESS`, and `SMTP_HOST` and `SMTP_PORT` or, with `MAIL_DRIVER=onesignal`, `ONESIGNAL_APP_ID` and `ONESIGNAL_API_KEY` (`start/env.ts`). See OneSignal below.
3. **`APP_URL`** must be the public `https://` address. Links in mails are made from it.
4. **`TRUST_PROXY`** (`http.trustProxy`) is `loopback` by default: only a proxy on the same machine is trusted. That is right for PM2 with nginx or Caddy on the same host. For any other layout, list the proxy there, or all visitors share the same rate limits.
5. **The reverse proxy** must use HTTPS, not buffer or compress `/__transmit/events`, allow uploads of 101 MB, and **not write query strings to its access log**, because the links in mails carry tokens there.
6. **Fill in and check the terms and the privacy page.** `node ace legal:gaps` lists what only the operator knows; fill it in `app/services/legal.ts`. Then have both texts (`inertia/pages/legal/`) checked by someone with legal knowledge. They are a draft, not legal advice.
7. **Make the texts true of what is launched.** The privacy page says that mails go through OneSignal and that it is asked to forget the address of a deleted login (`MAIL_DRIVER=onesignal`; change both for SMTP). Set the web server's logging as the filled-in text says.

## OneSignal

It sends mail only. Web push stays with the app's own keys, so that alert text is readable only on the device.

- An account, the app id and REST key, and a sending domain with DNS records at OneSignal are needed. Allow up to 48 hours for DNS.
- Send one real mail of each kind. Check that links are not rewritten, whether opening is tracked, whether an unsubscribe link is added, and that the HTML looks right.
- **Try that OneSignal really forgets an address** (`app/services/onesignal_forget.ts`). It documents no way to delete by address, so the app gives the address to a new user of its own and deletes that one. Send a mail to a test address, delete the login that has it, and look in OneSignal's list after some minutes. If the address is still there, the first request did not move it to the new user, and that file needs another way. Also see what the first request answers for an address that is there already, whether the address can get mail again after registering anew, and that both requests work with the key that sends mails.
- The free plan had 10,000 mails a month when this was looked up. Check the current limits.

## Known limits

Most important first.

| Limit                                    | What is there now                                                                                                                                                         | To plan                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Saved alerts name a former member as any | The words of a limit alert are kept as they were, without "former member"                                                                                                 | Accept, or mark them when they are shown      |
| **Reset mails can be used up**           | Someone can ask for 10 a day for another person's address, which blocks that person's own requests for up to a day                                                        | Accept, or limit differently for each network |
| Small leaks between members              | "Manage" without "See balance" tells whether an account is at zero, as only an empty one can be archived. Deleting a category tells that it has entries, even hidden ones | Accept, or change the messages                |
| Left out on purpose                      | No captcha on registration. An account's name cannot be hidden from one household. An entry cannot be moved to another household                                          | Only if they turn out to be needed            |
| Smaller                                  | Logout leaves Inertia's history in the browser. Tests can fail when they run across midnight in Dhaka. No test covers the invitation sweep in `commands/worker.ts`        |                                               |

- After restoring a database that is older than the files, do not run `node ace attachments:orphans --delete`: it would remove the files of newer entries.
- A dialog for removing or passing on that is open while the person leaves stays open, and pressing its button then says that they are not in the household.
- A web process that is stopped moments after it started, on a busy machine, can end with an error about a closed connection. Nothing is lost by it.
