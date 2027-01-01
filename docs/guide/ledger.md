# Money, dates, ledger and reports

## Money, dates and the ledger

**Money** is whole paisa in a JavaScript number. `app/utils/pg_types.ts` (set in `config/database.ts`) makes every `bigint` and `numeric` value, including `SUM` and `COUNT` in raw queries, a safe integer, and throws if it is not one. So cast fractions such as `AVG` to `float8`. Use `parseTaka`, `formatTaka` and `formatWithSign` (with the ৳) from `shared/money.ts` for text. Both sides import it as `#shared/money`.

**Dates** without a time are `YYYY-MM-DD` strings in models and queries, not `DateTime`, and months are `YYYY-MM`. Get "today" and "this month" (Asia/Dhaka) and month ranges from `app/utils/dates.ts`, never from `DateTime.now()`.

**An entry stays in the household it was made in.** Its row has `household_id`, and `from_owner_id` and `to_owner_id`, the owners of its accounts. With those, PostgreSQL refuses a category of another household, and an account owner or creator who is not a member, or is no longer one. `checkAccounts` returns the owners: save them whenever you save the accounts. A balance counts the entries of **all** households, while lists, totals and reports count one. Deleting a household adds what its entries did to accounts of former members to `opening_balance` (`keepBalancesOfFormer`), so that can be over `MAX_AMOUNT`, and changes without its owner doing anything.

**Ledger**: a `transactions` row has a positive `amount` that leaves `from_account_id` and arrives in `to_account_id`, so a balance is `opening_balance + sum(to) - sum(from)`. Database checks enforce the shapes:

- `expense`: from and an expense category; `income`: to and an income category
- `transfer`: two different accounts, no category
- `loan`: exactly one account, whose side gives the direction, no category, and a `loan_id` and `loan_part` (other types have neither)

A card's debt is a negative balance, and a positive one is overpaid: extra credit that raises what is available, but not the money totals or Safe to spend. Accounts, categories and users with entries cannot be deleted, so set `archived_at` on accounts and categories. Find built-in categories by household and `system_key`, not by name: each household has its own three (`addBuiltInCategories`). The database does not limit categories to two levels, so services must. Archived rows are left out of the unique name checks, so restoring one can fail.

**Personal costs**: an expense, and a scheduled cost, is the household's unless `personal_for_id` names the member it was for, who may differ from the payer. They count in limits, totals and reports like any other, and need no extra right.

- PostgreSQL refuses a non-member, and any entry but an expense with one. An entry that was for someone who has left can still be changed, and keeps them unless another choice is made.
- `personalForId` is optional in `createEntry`, `updateEntry` and the scheduled cost inputs. Left out, a new row is the household's and a changed one **keeps what it has**. Null makes it the household's, and so does another type.
- `markPaid` copies the plan's person, and later changes to the plan leave recorded expenses alone. Cash count shortfalls are household costs.
- `loadDetails` and `listScheduledItems` load `personalFor`, which the transformers send as `{ id, name }` or null; so does a cost in `upcoming`. Screens word it with `usePersonalLabel` ("Personal · You"), and give household costs no label.

`components/fields/cost_for.vue` is the choice in the entry and scheduled cost forms: null is the household, empty text "Personal" without a person. It is left out in a household of one, unless the cost is personal. The forms send `personalForId` for every expense: null for the household, and 0 without a person, which the validators refuse, so that it cannot become a household cost. In a multipart body (a form with files) null arrives as empty text, which the body parser makes null again. The pay form only says who the cost is for.

**Categories** (`app/services/planning/category_service.ts`) belong to a household, and names are unique within it. Every function takes the household first (`categoryOverview` a `Member`, as its `hasEntries` tells only of visible entries), and PostgreSQL refuses a parent from another one. They have two levels only: a subcategory has a parent of the same kind, and a parent has no parent. Every write locks the rows it touches `for update` in id order before checking the rules, so creating, moving or restoring a child always locks its parent. Archiving a parent archives its active children in the same transaction, and built-in categories can never be changed, archived or deleted. The starter set (`addStarterCategories`) runs under a PostgreSQL advisory lock per household and is refused once that household has any custom category.

**Where entries are written and read** (`app/services/ledger/` unless another folder is named):

| For                                   | Use                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| Writing income, expense and transfers | `ledger_service.ts` (`createEntry`, `updateEntry`, `deleteEntry`, `countCash`) only |
| Writing loan entries                  | `app/services/loans/loan_service.ts` only                                           |
| Balances                              | `app/services/accounts/balance_service.ts`                                          |
| Lists of entries                      | `entry_query_service.ts`                                                            |
| Choices of the form and the filters   | `entry_options_service.ts`                                                          |
| Locks and checks of all of these      | `entry_rules.ts`                                                                    |

- **Entries that are shown go through `loadDetails(member, entries)`** (`entry_details_service.ts`): one query for each table, not one for each relation as with `preload`, and with the member's rights on the accounts. A page that has read all members and categories, as the list has for its filters, passes them as `known`, so that they are not read again. `recentEntries`, `listEntries` and `findLoan` do that already. `tests/unit/transactions.spec.ts` counts the queries.
- **New code that writes `transactions` rows takes its locks in the order of [locks.md](locks.md)**, or a cash count can miss them. Pass `{ client }` to join a larger transaction.
- Bad input throws `LedgerException` with a `field` and a message for people. What is wrong with an amount, an account or a category is written once, as functions that give the message or null: `amountProblem` in `shared/money.ts`, and `accountProblem` and `categoryProblem` in `entry_rules.ts`. Scheduled costs and limits use them too, and throw their own exception.
- Amounts, including opening balances and limits, should not exceed `MAX_AMOUNT`.
- Do not allow archiving built-in categories.

New columns limited to a few values get a union type through `oneOf` in `database/schema_rules.ts`.

## Reports

**Read month and category figures only from `app/services/ledger/report_service.ts`**, so every screen agrees.

- `monthTotals`, `monthSeries`, `categoryTotals` and `compareMonths` are for months. `seriesAndTotals`, `comparePeriods` and `periodContributions` give the same for any `Period` (first and last day, both included), with the same queries.
- `previousPeriod` and `nextPeriod` in `dates.ts` say what comes before and after a period: whole months move by months, others by days.
- They take the `Member` and count only the household's entries, except `personalMonthTotals` (a person's own accounts, in all households).
- Only income and expense count. Spending is everyone's, and also works with only a household. Income is what the member can see. `net` is about viewable accounts only, so it can differ from income minus expense.
- Categories roll up to their current parent, and archived ones stay in, flagged. Percentages are left to the screen; `previous` can be 0.

`contributions(member, month)` says who paid the household's spending. It has each member, also with nothing, and each former member who paid something that month or for whom something was paid (`person.former`), by name then id. For each of them, and as `totals`:

- `household` and `personal`: the costs paid from their accounts (`from_owner_id`), whoever recorded them, and their `total`
- `spentOnThem`: the personal costs that were for them
