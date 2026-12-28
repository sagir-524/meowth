# Account access and account screens

## Account access

Only the owner may use an account, until they give another member of a household rights on it **in that household**. `account_permissions` has a row for those: `can_view` ("See balance"), `can_spend` ("Add expenses") and `can_manage` ("Manage"). No row means no rights, so accounts start private. PostgreSQL refuses a row for the owner, for someone who is not a member and with nothing allowed, and removes it when either leaves the household.

- `app/services/account_access.ts` is the only place that decides: `accessTo(member, ids, client)` for writes, `onlyVisibleEntries` and `onlyVisibleLoans` for every query that reads entries or loans, `canSeeEntry` and `canSeeLoan` for one row, and `viewableAccountIds(member)` for `whereIn`. The conditions exist twice, as SQL and in code; `tests/unit/private_reads.spec.ts` compares the two. `setAccess` is for the owner only and throws `AccessError` with a `field`; `PUT /accounts/:id/access` saves all members at once with `setAccessOfAll`.
- Screens only offer what the server takes: `accountsToChoose` gives `canSpend` in the shared prop `entryForm`, `changeableEntries` gives each listed entry `canChange`, and `loanActions` says what can be done with a loan. Who was given what (`givenAccess`) is sent to the owner of the account only.
- **Ask it after the accounts are locked, in a query of its own.** `setAccess` locks the account `for update`, so a right that was taken away while a write waited no longer counts.
- **Visible entries** are every expense, those with a viewable account on either side, and those the person recorded. A loan is visible to whoever added it and to people who can view an account that one of its entries is on; one from before the app only to whoever added it. Whoever sees a loan sees all its repayments with their files.
- **What someone cannot see does not exist for them**: the same 404 or service message as for a missing id, on reads and writes. Services decide that with `checkIsThere` once the accounts are locked, before any other refusal.
- Private figures are left out on the server and sent as null, and pages say "Private". `hasHiddenAccounts` (dashboard, reports; archived accounts too) and `hiddenAccounts` (accounts page; a count of active ones) say that figures leave accounts out.
- An entry needs "Add expenses" on `accountInCharge`: the account the money leaves, or the receiving one if it leaves none (income, and loan money that arrives). So a transfer can go to any account of a member. Changing or deleting an entry, and adding or removing its files, needs it on the account it had, and moving it also on the new one. Who recorded it does not matter.
- Deleting a loan needs it on the accounts of all its entries. Any member can add, change and delete scheduled costs, but setting another account or paying from one needs it.
- Changing, archiving and restoring an account needs "Manage", and a cash count needs that and "See balance". Only the owner deletes it.
- **No message may tell what someone cannot see.** Without "See balance", the opening balance and credit limit are neither read nor changed, whatever is sent, with the same answer for every value: a refusal of only wrong ones would let people guess it. Check rights before anything that names an amount, and before those, refuse a hidden entry or loan as missing.
- In tests, give someone rights with `giveAccess(account, person, { spend: true })`. `createAccount` without a `userId` belongs to the first person, so another one needs it. `tests/unit/account_access.spec.ts` has the table of all actions: add new ones there.
- **Every signed-in route needs a case in the privacy test** (`tests/functional/privacy.spec.ts`, `PAGES` or `CHANGES`), which fails without one. It searches every answer for the amounts and names in `SECRETS` (`tests/helpers/private_household.ts`), so a new kind of private figure goes there.

## Account screens and shared form pieces

`app/services/accounts.ts` is the only place that creates, changes, archives, restores and deletes accounts; it throws `AccountError` with a `field`. Every account belongs to the person who added it (`user_id`, which a trigger keeps from changing), and its name is unique among that person's active accounts. Members of a household see each other's accounts, and any other gives a 404. What they may do with them is under Account access. `accountOverview(member)` gives null for a balance and card status without "See balance", and `hasEntries` only to the owner; its totals cover viewable accounts. The buttons follow those rights; "Access" (`access_form.vue`) and "Delete" are the owner's. A person can have several cash accounts; `ownCashAccountId` is the oldest active one. Only an empty account can be archived, archived ones cannot be edited, and only one without entries can be deleted, counting the entries of all households. A person can have `MAX_ACCOUNTS` (50), archived ones included: `createAccount` locks their row and counts. `createCashAccountFor` does not count, so joining a household never fails for it. An entry being saved holds account locks and then waits for the person's row (its foreign keys), so whatever locks that row must not hold an account lock. The ledger still lets an old entry on an archived account be changed or deleted, which gives that account a balance that the totals leave out, so entry screens must deal with this. `inertia/pages/accounts/index.vue` is the pattern for a page with forms in dialogs; its controller shows how service errors become field errors (forms) or an error toast (buttons).

Two people can use the same account name, so never show one by itself: `useAccountNames` (`inertia/lib/accounts.ts`) adds the owner to those that are not one's own. Data for it needs `userId` and `owner`.

Reuse these for money forms:

- `taka({ allowNegative? })` (`app/validators/money.ts`): a VineJS field that takes taka text and gives paisa, capped at `MAX_AMOUNT`. Zero passes; the ledger refuses it for entries. Add `.optional()` if needed
- `<MoneyInput v-model="text" name="amount" allow-negative?>`: the text field, with `id` and `aria-*` passed to the input
- `<Money :paisa>` and `taka(paisa)` / `parseTaka` from `~/lib/money`
- `<FormField id label error? hint? v-slot="{ attrs }">`: label, hint and error around a control
- `<ResponsiveDialog v-model:open title description?>`: dialog from 768 px, drawer on phones; returns focus to whatever had it

A form's `errors` are typed from the first validator its controller calls, so cast them when a form has more fields.
