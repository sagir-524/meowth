# Entries and attachments

## Entries: the form and the list

- The add and edit form is `inertia/components/transactions/entry_form.vue`, hosted once by the app layout. Open it with `openNewEntry()` or `openEditEntry(entry)` from `inertia/lib/entry_form.ts`. An entry with `canChange` false opens read-only (`entry_view.vue`).
- A select of the account that money leaves takes `usableAccounts(accounts, ...keep)` (`inertia/lib/accounts.ts`). Keep the saved and the chosen one, so that a right taken away meanwhile does not empty the field, and add a saved one that is no choice any more, as it is archived, with `withUsed`. The target of a transfer offers all, private ones of others as "Private account".
- A form whose entry or loan can disappear while it is open passes `keepOpenWhenGone` (`inertia/lib/forms.ts`) as `onHttpException`, or the error page replaces it. The file also has what such forms do when the day changes (`followToday`) and with files (`useFormFiles`, `changedFiles`).
- Its choices come from `GET /entry-form` (`entryFormOptions` in `app/services/ledger/entry_options_service.ts`), asked for each time a dialog with a form opens, and never sent with a page: the household's active accounts, with their owners and `canSpend`, categories, the members as `people` (the person first), own cash account, today. Keep it to three light queries, as someone waits for them. `components/fields/entry_choices.vue` goes around every form that needs them, for loans and scheduled costs too: it shows that they are loading or could not be loaded, puts the focus in the form once it is there, and asks again after a refusal or "Save and add another".
- Saving redirects back with the query string (`response.redirect().withQs().back()`); plain `back()` drops the list's filters.
- The list's filters are in the URL and read by `readFilters`, which ignores bad values. The dates are a month (this one by default, never a later one), `from` and `to`, or `month=all`. `from` and `to` (see [ui.md](ui.md)) go before `month`, which is then null. `PeriodPicker`, shared with the reports page, changes them and keeps the filters; the list keeps the dates while filters and pages change. `for` is `household`, `personal` or a member's id; it lists only expenses, and someone outside the household finds nothing. A former member is not among the choices, but their id still finds what they recorded or what was for them, and the select then shows them (`formerChosen`). The accounts of former members find nothing.
- Choices side by side, such as the type of an entry, are `components/segmented.vue`.
- With only an account (and month or period) as filter, and "See balance" on it, `listEntries` also returns `otherEntries`: what other households did with that account. They have a date, direction and amount, and the household's name only for its current members. Never select more there. They count in the paging, not in the totals.
- Flash `warning` is a second toast that does not replace `success`. Whatever changes or deletes an entry gives `archivedWarning` (`entry_query_service.ts`) to `toastWarning`, for money that is left on an archived account.
- A drawer's swipe gesture swallows taps on elements that are not buttons or inputs: put `data-reka-swipe-ignore` on custom lists inside `ResponsiveDialog`.
- `deleteEntry` returns the entry with its attachments loaded; their `storagePath`s go to `removeFiles` after the commit. A screen calls `removeEntry` (`app/services/workflows/entry_workflow_service.ts`), which does that.

## Attachments

Files of an entry (any `transactions` row, loan repayments included) are handled only by `app/services/attachments/attachment_service.ts`. They are stored under a random name, a UUID, with details in `attachments`. `DRIVE_DISK` says where:

- `fs` (the default): in the folder `ATTACHMENTS_PATH` (default `storage/attachments` under the app root, ignored by git; set an absolute path on a persistent volume in production). Only the app's own user can read it.
- `s3`: in the bucket `S3_BUCKET`, at its top level. The names are the same, so rows need no change when files are copied from one to the other. **Everything in the bucket belongs to this installation**, so no two may share one.

- To save: `saveWithAttachments((client) => ledgerWrite(..., { client }), { add, removeIds }, member)`. The write must leave the entry's row and accounts locked, which enforces the limit of 10 and the rights. Files are stored before the transaction begins and removed again if anything fails; removed ones go after the commit. It throws `AttachmentException` for the `attachments` field.
- **Storage limits**: 500 MB for each household (`MAX_HOUSEHOLD_STORAGE`), and `ATTACHMENTS_TOTAL_LIMIT` for the whole app (`mb` or `gb`, 20 GB by default). `saveWithAttachments` checks both after the new rows are written and the removed ones are gone, so replacing a file works at the limit. Files on entries with an account of a former member count for the app only (`filesInHand`), as nobody in the household can remove them; `storageShare` follows that. It takes an advisory lock for the household, adds up `attachments.size`, and then does the same for the app. These locks come last in the lock order, and only adding files takes them. They are advisory locks: one on the household's row could hold up every insert that refers to it.
- **No message or screen may say how much is used**, as that counts files on entries that a person may not see. `/household` shows it to the owner only, rounded to tens of a percent by `storageShare`. An exact figure would tell even the owner when a private entry gets a file, and how large it is. Other members do not get the prop at all.
- Each person can send 60 requests with files an hour and 300 a day (`entry_uploads_middleware.ts`), counted before the body is read. Every multipart body counts, so forms send one only when they have files; without files nothing is counted or refused.
- Uploads: `multipart.autoProcess` is off in `config/bodyparser.ts`, because the body parser runs before auth. A route that takes files must be inside the `auth` group and use `middleware.entryUploads()`, which sets `ctx.uploads`; elsewhere a multipart body is ignored. The CSRF token has to be in the header.
- The type comes from the content (`app/services/attachments/file_type.ts`), never the name or the browser. Limits and messages are shared with the browser in `shared/attachment_rules.ts`.
- `GET /attachments/:id` needs sign-in, opens only files of the open household whose entry or loan the person can see, and sends a sandbox CSP and `no-store`; images and PDFs open inline, the rest download.
- The form field is `inertia/components/fields/attachment_field.vue`, which the loan forms use too.
- Tests get their own temporary folder (`tests/suite_env.ts`). Those of the S3 store use `useBucket` (`tests/helpers/s3_store.ts`): a bucket for each suite and slot in the local SeaweedFS, `meowth-test-<suite>-<slot>`, made at the start and removed at the end. Development has the bucket `meowth`.

### The store

`app/services/attachments/attachment_store_service.ts` is the only user of the disk in `config/drive.ts`, and only `attachment_service.ts` and `attachment_orphan_service.ts` use it, because it does not ask for rights. The drivers are `attachment_disks.ts` (folder) and `s3_driver.ts` (bucket, imported only with `s3`).

- **No links and no route of Drive.** The config has no `serveFiles`, `routeBasePath` or `urlBuilder`, and nothing calls `getUrl` or `getSignedUrl`: such a link works for anyone who has it.
- **Never wait for the store inside a transaction**, which would keep rows and accounts locked for as long as it hangs.
- **Missing is not the same as not available.** Only `ENOENT`, `NoSuchKey` and `NotFound` mean a missing file (404, with a warning in the log). A bucket that does not exist also answers `NotFound` to a question about a file, so `openFile` reads to be sure. Everything else is a `StoreUnavailableException`: a 503 with a page of its own when opening, after the rights are checked, and `AttachmentException` on the field when saving. Entries without new files never need the store, and removing files never fails, but logs what is left behind.
- **Time limits** are in `STORE_LIMITS`. Before the first upload it asks a small question, so a store that hangs is found in 6 seconds and before anything is sent. An upload has 10 seconds and 2 more for each MB, and all of a request 45. With the removals after a failure that stays below the 60 seconds many proxies wait. 100 MB took 3 seconds locally. Three uploads run at once, each with its file in memory.
- A download has no limit as a whole. It ends if the store sends nothing for 15 seconds, but not because its reader is slow. When the browser goes away, the connection to the store closes at once.
- Deleting a household removes its files after the commit and without waiting (`removeFilesLater`).
- **What can stay behind** without a row: an upload that was given up but arrives after its removal, a removal that failed, and the files of a process that was killed. The first two are logged with their names. `node ace attachments:orphans` finds them all.
- **Never log an error of the S3 client itself.** Its message and response can hold the access key and a signature. `visible` picks what may be logged.
- **Listing does not go through Drive**, whose `listAll` throws at names it does not like, such as one with brackets, that someone else put there. Each driver has `pages` and `describe` (`Listing` in `attachment_disks.ts`). A list that cannot be read to its end is a `StoreUnavailableException`, never a shorter list.

### Files without a row

`node ace attachments:orphans` (`commands/attachments_orphans.ts`, rules in `app/services/attachments/attachment_orphan_service.ts`) lists stored files that no row knows, and removes them only with `--delete`. Nothing runs it by itself. It also counts, with their ids, the attachments whose file is missing, and never changes those rows.

The danger is removing files that are needed, so:

- Only files with a name as the app gives it (a UUID, at the top level) are touched. Anything else is counted as not from Meowth, and its name is not shown, as a person may have chosen it.
- Only files older than a day by the store's date: a younger one may be an upload whose entry is being saved, which takes under a minute. This machine's clock would have to be nearly a day ahead of the store's to matter.
- The store is listed **before** the database is asked about each page, and the database is asked again right before each batch of 100 is removed.
- Missing files are only reported for rows that were there before the listing began.
- The command shows the database (name and host) and the store (folder, or bucket and address) it works on. On a terminal it asks before removing; without one, as under cron, `--delete` is enough, as the checks below still hold.
- `--delete` removes nothing, and fails, if the database has no attachments, if it knows none of the stored files, or if more than 10 files and more than half of those older than a day would go. That is the wrong database or store until someone has made sure, and then adds `--force`.
- A store that is down, a missing bucket or an unreadable folder fails, and so does a store that shows none of the files the database knows, `--force` or not.
- These checks cannot tell a **copy** of the database, or a restored older backup, from the real one: files added since have no row in it.
