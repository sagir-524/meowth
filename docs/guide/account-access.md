# Account access and account screens

## Account access

Only the owner may use an account, until they give another member of a household rights on it **in that household**. `account_permissions` has a row for those: `can_view` ("See balance"), `can_spend` ("Add expenses") and `can_manage` ("Manage"). No row means no rights, so accounts start private. PostgreSQL refuses a row for the owner, for someone who is not a member and with nothing allowed, and removes it when either leaves the household; returning does not bring it back.

- `app/services/access/` is the only place that decides. `account_access_service.ts` has the rights on accounts: `accessTo(member, ids, client)` for writes, and `viewableAccountIds(member)` for `whereIn`. `visibility_service.ts` says which entries and loans someone sees: `onlyVisibleEntries` and `onlyVisibleLoans` for every query that reads entries or loans, `canSeeEntry` and `canSeeLoan` for one row, and `canManageLoan` for who may change a loan. `departure_service.ts` follows from it and says what is lost or goes when someone leaves or deletes their login. `access_sql.ts` is only for this folder. The conditions exist twice, as SQL and in code; `tests/unit/private_reads.spec.ts` compares the two. `setAccess` (`account_sharing_service.ts`) is for the owner only and throws `AccessException` with a `field`; `PUT /accounts/:id/access` saves all members at once with `setAccessOfAll`.
- Screens only offer what the server takes: `accountsToChoose` gives `canSpend` in the shared prop `entryForm`, `changeableEntries` gives each listed entry `canChange`, `lostRepayments` gives `canOnlyDelete`, and `loanActions` says what can be done with a loan. Who was given what (`givenAccess`) is sent to the owner of the account only.
- **To the household, the accounts of a former member do not exist**, and to them, neither do those of the household: `accessTo` needs both people to be members now. `refusalToChange` says why an entry cannot be changed: it is on such an account (`former`, on either side), or "Add expenses" is missing (`spend`). `hasHiddenAccounts` is also true when an expense was paid from such an account, as the figures leave the account out.
- `onlyEntriesGoingWith` and `onlyLoansGoingWith` say what is deleted with somebody's login: what only they could see, on their accounts only. `onlyLoansLostWith` (hidden when someone leaves) and `onlyLostLoans` (nobody will ever see it) are the others about what stays visible. All four repeat the rules below, shares included, so change them together.
- **Ask it after the accounts are locked, in a query of its own** (see [locks.md](locks.md)). `setAccess` locks the account `for update`, so a right that was taken away while a write waited no longer counts.
- **Visible entries** are every expense, those with a viewable account on either side, and those the person recorded. Whoever sees a loan sees all its repayments with their files, on the loan, also those that are not in their list of entries.
- **Visible loans** are those the person added, those shared with them by name or with everyone, and those with an entry on an account they can view. One from before the app is not shown for an account, only to whoever added it, to those it is shared with, and to whoever recorded an entry of it on their own account. `SEES_LOAN` is the one place that says this in SQL, with `canSeeLoan` as its counterpart in code. The person there is a value or a column of the query around it, so lists, `loansVisibleTo(column)` (notifications) and `viewersOfLoan(loan, client)` (current members who see one loan) are the same rule. `loansVisibleTo` still has whoever added a loan after they left, so ask for membership beside it.
- **What someone cannot see does not exist for them**: the same 404 or service message as for a missing id, on reads and writes. Services decide that with `checkEntryIsThere` and `checkLoanIsThere` once the accounts are locked, before any other refusal.
- Private figures are left out on the server and sent as null, and pages say "Private". `hasHiddenAccounts` (dashboard, reports; archived accounts too) and `hiddenAccounts` (accounts page; a count of active ones) say that figures leave accounts out.
- An entry needs "Add expenses" on `accountInCharge`: the account the money leaves, or the receiving one if it leaves none (income, and loan money that arrives). So a transfer can go to any account of a member. Changing or deleting an entry, and adding or removing its files, needs it on the account it had, and moving it also on the new one. Who recorded it does not matter.
- **Changing or deleting a loan needs `canManageLoan`**: the creator, a share with `can_manage`, or the owner of the account of the opening entry. Sharing has nothing to do with rights on accounts, so "Add expenses" is asked as well where money changes (amount, date, direction, account, files), and alone it no longer lets anyone edit a loan. Deleting needs it on the accounts of all its entries. Repaying needs only sight of the loan and "Add expenses" on the account. Ask `canManageLoan` with the loan locked, after the check that it is visible, so that a hidden loan still looks missing.
- Any member can add, change and delete scheduled costs, but setting another account or paying from one needs it.
- Changing, archiving and restoring an account needs "Manage", and a cash count needs that and "See balance". Only the owner deletes it.
- **No message may tell what someone cannot see.** Without "See balance", the opening balance and credit limit are neither read nor changed, whatever is sent, with the same answer for every value: a refusal of only wrong ones would let people guess it. Check rights before anything that names an amount, and before those, refuse a hidden entry or loan as missing.
- In tests, give someone rights with `giveAccess(account, person, { spend: true })`. `createAccount` without a `userId` belongs to the first person, so another one needs it. `tests/unit/account_access.spec.ts` has the table of all actions: add new ones there.
- **Every signed-in route needs a case in the privacy test** (`tests/functional/privacy.spec.ts`, `PAGES` or `CHANGES`), which fails without one. It searches every answer for the amounts and names in `SECRETS` (`tests/helpers/private_household.ts`), so a new kind of private figure goes there.

## Account screens and shared form pieces

`app/services/accounts/account_service.ts` is the only place that creates, changes, archives, restores and deletes accounts; it throws `AccountException` with a `field`.

- Every account belongs to the person who added it (`user_id`, which a trigger keeps from changing), and its name is unique among that person's active accounts. Members of a household see each other's accounts, and any other gives a 404. What they may do with them is under Account access.
- `accountOverview(member)` gives null for a balance and card status without "See balance", and `hasEntries` only to the owner; its totals cover viewable accounts. The buttons follow those rights; "Access" (`access_form.vue`) and "Delete" are the owner's.
- `accountSummaries(member)` (`balance_service.ts`) is the short list of the dashboard: the active accounts with owner, balance and card status, in one query. It follows the same rules, and `tests/unit/private_reads.spec.ts` compares the two. `accountsToShow` and `ifViewable` (`account_access_service.ts`) are for such queries: a private figure is null before it leaves PostgreSQL.
- **Archived accounts are in no list or total of balances** but the archived ones of the accounts page. Old entries on them still count as income and spending, can be filtered by, and keep them as a choice when they are changed.
- A person can have several cash accounts; `ownCashAccountId` is the oldest active one.
- Only an empty account can be archived, archived ones cannot be edited, and only one without entries can be deleted, counting the entries of all households.
- The ledger still lets an old entry on an archived account be changed or deleted, which gives that account a balance that the totals leave out, so entry screens must deal with this.
- A person can have `MAX_ACCOUNTS` (50), archived ones included: `createAccount` locks their row and counts. `createCashAccountFor` does not count, so joining a household never fails for it.
- The account form sends `openingWas`, the opening balance it was opened with. An unchanged figure then leaves the stored one as it is, and a changed one is refused if the stored one is another by now: the deletion of a household that the owner has left may have added to it, and an old form must not undo that.
- `inertia/pages/accounts/index.vue` is the pattern for a page with forms in dialogs; its controller shows how service errors become field errors (forms) or an error toast (buttons).

Two people can use the same account name, so never show one by itself: `useAccountNames` (`inertia/lib/accounts.ts`) adds the owner to those that are not one's own. Data for it needs `userId` and `owner`.

Reuse these for money forms:

- `taka({ allowNegative? })` (`app/validators/money.ts`): a VineJS field that takes taka text and gives paisa, capped at `MAX_AMOUNT`. Zero passes; the ledger refuses it for entries. Add `.optional()` if needed
- `<MoneyInput v-model="text" name="amount" allow-negative?>`: the text field, with `id` and `aria-*` passed to the input
- `<Money :paisa>` and `taka(paisa)` / `parseTaka` from `~/lib/money`
- `components/fields/`: `account_select.vue`, `category_picker.vue`, `cost_for.vue` and `attachment_field.vue`, for the forms of entries, loans and scheduled costs
- `<FormField id label error? hint? v-slot="{ attrs }">`: label, hint and error around a control
- `<ResponsiveDialog v-model:open title description?>`: dialog from 768 px, drawer on phones; returns focus to whatever had it

A form's `errors` are typed from the first validator its controller calls, so cast them when a form has more fields.
