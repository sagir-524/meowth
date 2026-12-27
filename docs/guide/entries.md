# Entries and attachments

## Entries: the form and the list

- The add and edit form is `inertia/components/transactions/entry_form.vue`, hosted once by the app layout. Open it with `openNewEntry()` or `openEditEntry(entry)` from `inertia/lib/entry_form.ts`. An entry with `canChange` false opens read-only (`entry_view.vue`).
- A select of the account that money leaves takes `usableAccounts(accounts, ...keep)` (`inertia/lib/accounts.ts`). Keep the saved and the chosen one, so that a right taken away meanwhile does not empty the field. The target of a transfer offers all.
- A form whose entry or loan can disappear while it is open passes `onHttpException` and returns false on a 404, or the error page replaces it.
- Its choices come from the shared prop `entryForm` (`entryFormOptions` in `app/services/transactions.ts`), sent with every signed-in page: the household's active accounts, with their owners and `canSpend`, categories, the members as `people` (the person first), own cash account, today. Keep it to three light queries.
- Saving redirects back with the query string (`response.redirect().withQs().back()`); plain `back()` drops the list's filters.
- The list's filters are in the URL and read by `readFilters`, which ignores bad values. `for` is `household`, `personal` or a member's id; it lists only expenses, and someone outside the household finds nothing.
- Choices side by side, such as the type of an entry, are `components/segmented.vue`.
- With only an account (and month) as filter, and "See balance" on it, `listEntries` also returns `otherEntries`: what other households did with that account. They have a date, direction and amount, and the household's name only for its members. Never select more there. They count in the paging, not in the totals.
- Flash `warning` is a second toast that does not replace `success`.
- A drawer's swipe gesture swallows taps on elements that are not buttons or inputs: put `data-reka-swipe-ignore` on custom lists inside `ResponsiveDialog`.
- `deleteEntry` returns the entry with its attachments loaded; pass their `storagePath`s to `removeFiles` after the commit.

## Attachments

Files of an entry (any `transactions` row, loan repayments included) are handled only by `app/services/attachments.ts`. They are stored under a random name in `ATTACHMENTS_PATH` (default `storage/attachments` under the app root, ignored by git; set an absolute path on a persistent volume in production), with details in `attachments`.

- To save: `saveWithAttachments((client) => ledgerWrite(..., { client }), { add, removeIds }, member)`. The write must leave the entry's row and accounts locked, which enforces the limit of 10 and the rights. Files are written before the commit and removed if anything fails; removed ones are unlinked after it. It throws `AttachmentError` for the `attachments` field.
- Uploads: `multipart.autoProcess` is off in `config/bodyparser.ts`, because the body parser runs before auth. A route that takes files must be inside the `auth` group and use `middleware.entryUploads()`, which sets `ctx.uploads`; elsewhere a multipart body is ignored. The CSRF token has to be in the header.
- The type comes from the content (`app/services/file_type.ts`), never the name or the browser. Limits and messages are shared with the browser in `app/services/attachment_rules.ts`, so keep it free of server imports.
- `GET /attachments/:id` needs sign-in, opens only files of the open household whose entry or loan the person can see, and sends a sandbox CSP and `no-store`; images and PDFs open inline, the rest download.
- The form field is `inertia/components/transactions/attachment_field.vue`; loan screens can reuse it.
- Tests get their own temporary folder (`tests/suite_env.ts`).
