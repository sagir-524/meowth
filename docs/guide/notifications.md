# Live alerts, notifications and web push

## Live alerts and notifications

- `deliverAlerts` (`app/services/alert_delivery.ts`) sends saved alerts through each entry of `CHANNELS`, only to their recipients. It works in the worker and in the web server. Their words come from `app/services/alert_text.ts`, shared with the browser.
- **The words are per person**: `householdName` is set only for someone who is in several households, and then the title names it. So make messages with `alertMessages(copies)`, where a copy is a notification and a user, never once for everyone.
- `notifications.household_id` is null for `card_due`, and for `invited`, as that person is not in the household yet: nothing may open or name it by id. `notifications_shape_check` says which columns each kind has, so a new kind has to replace it.
- The three kinds about invitations name the household in their title for everyone, from a copy, so their `householdName` is null. Put names that others chose into words only through `typed` and `shortEmail` (`alert_text.ts`), which cut them and drop line breaks and invisible characters.
- `POST /notifications/:id/open` opens the notification's household, then goes to what it is about. The server works out the address (`targetOf`). The list is over all of a person's households, and works without one.
- **Read recipients through `currentCopies`** (`notifications.ts`): it leaves out the notifications of a household that the person does not belong to now, in the list, the count, live messages and pending pushes. The rows stay, so they are back if the person returns.
- Each person has one live channel, `alertChannel(userId)`. `start/transmit.ts` refuses every other name itself, because Transmit allows channels it has no rule for and its patterns ignore some slashes.
- Live messages use Transmit over Redis: the worker publishes, the web server holds the streams. ioredis does not prefix pub/sub names, so `config/transmit.ts` puts `REDIS_KEY_PREFIX` in the channel. Import from `@adonisjs/transmit/transports/redis`; `/transports` also loads MQTT, which is not installed. A message published while either side has no Redis is lost; the saved alert is not.
- `start/transmit.ts` (web and tests only) has the routes, all behind `middleware.liveAuth()` (401, never a redirect). Requests that screens make by themselves must be listed in `isQuietRequest`, which keeps them from saving the session or using "Remember me".
- Open streams are ended on logout, and within 30 seconds of a password change (`app/services/live_streams.ts`). A session that only expires keeps its open stream.
- In the browser, `inertia/lib/alerts.ts` holds the one stream and the unread count, started by the app layout. Do not `toast.dismiss()` everything: that would remove alert toasts.
- The bell is deliberately not in `navItems`, so that it does not take a bottom bar slot.

## Web push

- Keys (`VAPID_*`) are optional and come from `pushKeys()` in `app/services/push_keys.ts`; null means push is off. `node ace push:keys` adds them to `.env` and never replaces any. The web server and the worker need the same ones.
- `push_deliveries` has one row per alert and device still to be sent. `queuePushes` saves them with the alert, for its recipients' devices, `startPushes` claims and sends what is due without being waited for, and the worker's sweep picks up the rest. A row is deleted once accepted, after 5 attempts, or at `expires_at`: 6 hours after the expense changed, the end of the day for a reminder, or 24 hours for an invitation (never later than the invitation itself) or its answer. The push of an invitation is dropped when it can no longer be answered, which `onlyWanted` checks at each attempt, and so is one of a household that the person has left. A repeat has the same notification tag, so it replaces the first.
- 404 and 410 delete a subscription, except in its first minute: Google answers 410 for brand-new ones. Do not use the "Topic" header, as Google keeps only four per device.
- `app/services/push_subscriptions.ts` knows the browser by its signed `push_device` cookie, which outlives the session: push goes on when a session expires, and stops on logout, when someone else signs in there, or on a password reset. `signIn` calls `recogniseDevice` for that. Endpoints must be on its list of push services. Never log or show an endpoint.
- In the browser, `inertia/lib/push.ts` compares the shared prop `push` with the browser's own state and repairs it. Its changes run one at a time (`inTurn`).
- `public/sw.js` is served as it is. It must show a notification for every push and must not get a `fetch` handler. New files in `public/` need their path in `config/static.ts`.
- Tests use `fakePushService` (`tests/helpers/push.ts`). Await `pushesSettled()` before a test ends.
