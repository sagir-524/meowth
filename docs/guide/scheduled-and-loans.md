# Scheduled costs, Safe to spend and loans

## Scheduled costs and reminders

- `app/services/scheduled_items.ts` owns scheduled costs and throws `ScheduledItemError` with a `field`, also for what the ledger refuses. A cost is only a plan until `markPaid` records its expense through the ledger. The row in `scheduled_payments`, unique per item and due date, is what makes that happen once.
- A cost stays in the household it was made in. PostgreSQL refuses a category, an account owner or a creator that is not of it, and a payment that links two households. Its row has `account_owner_id`: `checkReferences` returns it, so save it with `account_id`. Deleting the account clears both, in all households of its owner. When its owner leaves the household, `releaseScheduledItems` clears both there, and makes costs that were for them the household's.
- Due dates are always counted from `anchor_on` (`occurrence` in `app/services/dates.ts`), never from the last one, so that the 31st returns after February. Only a new due date or frequency moves the anchor.
- `next_due_on` is the first unpaid date and is only set by `saveNextDue` or a new schedule. Read due dates with `unpaidOccurrences(household, { from?, to })`, as an item can have several.
- Deleting the expense makes its date unpaid again: `deleteEntry` calls `lockPaymentOf`, and `reopenPayment` once the rights are checked (`app/services/scheduled_payments.ts`, which must not import the ledger). The payment's row stays with a null `transaction_id`, because the schedule may have moved since. Any other way of deleting entries must call them too, or the database refuses.
- Lock order: entry, scheduled item, accounts by id, category, the members it names.
- A card's bill is what was owed at the end of its last statement date before the due date, minus what arrived since: `cardBills` in `app/services/card_bills.ts`. It is not the card's whole debt. Screens give the `Member`, for the cards they can view; the reminders are about `'all'`, and go once to everyone who can view the card in any household (`viewersOf`). When that right ends, `currentCopies` (`notifications.ts`) leaves the reminder out of their list, count and pending push, so read `notification_recipients` through it.
- `runReminders` (`app/services/reminders.ts`) is called by the worker's sweep every minute, not planned in Redis. From 08:00 in Dhaka it makes the reminders for dates 3 days ahead and today, for each household and then for all cards. Each of these is a series of its own in `reminder_days` (a null household is the cards), saved in one transaction with its reminders. One that fails is logged and tried again at the next sweep, without stopping the others. After a pause a series also covers its missed days, up to 14, but none from before its household was made. Pass `now` in tests.
- `notifications.kind` is `limit`, `cost_due`, `card_due` or one of the three about invitations, and a database check says which columns each has. In code, use the `AlertMessage` union from `alertMessage`, not the nullable columns.

## Scheduled screens and Safe to spend

- `/scheduled` (`scheduled_controller.ts`) lists the costs and what is overdue or due in 30 days. Add, edit and pay choices come from the shared prop `entryForm`.
- `app/services/safe_to_spend.ts` is personal, the same in every household: the money in one's own accounts (`ownTotals`) minus the debt on one's own cards, the savings target and unpaid costs to the end of this month in all households (`ownUnpaidOccurrences`: set to one's own account, or added by oneself without one; those of a household that one has left do not count). Card bills are already in the debt, so never subtract them again. Its breakdown links only to `/budgets`, as the accounts and scheduled pages show the open household.
- `app/services/upcoming.ts` merges costs and card bills, also for the dashboard's "Coming up". A card gets one row, because a later bill includes an unpaid earlier one, and bills from before the card was added are left out. Only a cost's next due date is `payable`.

## Loans

- `app/services/loans.ts` owns loans and their entries and throws `LoanError` with a `field`. The ledger refuses to change or delete a loan entry. Loans are not income or spending, and never queue limit checks.
- A loan has at most one `opening` entry (lent: from the account; borrowed: to it); `repayment` entries go the other way. A loan with `predates_app` has no opening entry, because opening balances include it; its amount is what was still owed.
- A loan stays in the household it was made in (`loans.household_id`), also one without entries. PostgreSQL refuses an entry of another household for it, and a creator who is not a member. Once one of its entries is on an account of a former member, the loan cannot be changed or deleted, nor can that entry, but it can be repaid on other accounts. Every function takes the `Member` or household.
- Outstanding (amount minus repayments) and settled are computed, never stored. Screens take them, and the totals, from `listLoans`, `findLoan` and `loanTotals`, which take the `Member` and cover visible loans.
- Lock order: entry, loan `for update`, accounts by id, the members it names. Read the repayment sum only after locking the loan.
- With files, pass `addRepayment` or `updateRepayment` to `saveWithAttachments`; for the opening entry, return `(await createLoan(...)).opening!` (or `updateLoan`) from the write. `deleteRepayment` returns the entry with attachments, `deleteLoan` returns `storagePaths`; pass them to `removeFiles` after the commit.
- `/loans` and `/loans/:id` (`loans_controller.ts`) hold the loan and repayment forms (`components/loans/`). A loan from before the app has no entry, so its form refuses files.
- The screens say "Owed to us" and "We owe". The most a repayment can be changed to is `repaymentRoom`.
- Entries carry `loan` (preloaded by `entriesQuery`; null if the member cannot see the loan, and then the row says only "Loan repayment"); `entry_row.vue` words them with `loanEntryTitle` (`inertia/lib/loans.ts`) and links to the loan instead of opening the entry form.
