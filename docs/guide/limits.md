# Limits, savings and budgets

## Limits and savings

`app/services/planning/budget_service.ts` is the only place that reads or writes limits and the savings target; it throws `BudgetException` with a `field`. Spending comes from the report service.

- `category_limits` and `budgets` have no `household_id`: theirs is the category's. Their functions take the household first; the worker, which has no person, takes it from the expense. A savings target has a `user_id` instead: its functions take the person.
- `category_limits` and `savings_targets` hold a row for each month in which the default changed (`from_month`), valid until the next row. So never update an older row, and record a removed default as a row with a null `amount`. `budgets` holds the overrides of single months; null there is "no limit this month".
- `setDefaultLimit` and `setSavingsTarget` always start in the current month. Only `setMonthLimit` can change another month.
- Totals count a parent's limit instead of its subcategories' limits, so do not add up the rows of `budgetOverview` on a screen.
- `limitStatuses(household, categoryId, month, { client })` gives what an expense counts toward: the category, then its parent, only those with a limit.

## Budgets

- `app/services/planning/budget_service.ts` owns limits and the savings target; `/budgets` reads `budgetOverview(member, month)` only. Its `savings` are the person's: their target against the net of their own accounts in all households (`personalMonthTotals`); the rest is the household's. The screen's month is `readBudgetMonth` (up to 12 months ahead, else this month).
- A usual limit always starts this month, so past months get only their own limit (`limit_form.vue` offers no usual-limit change there). The form prefills this month's usual limit, not the viewed month's: `budgetOverview` gives it, and this month's savings target, as `usualLimits` and `currentTarget` in the same queries.
- `router.delete(url, options)` takes its options second, unlike `post` and `put`; with `{}` there, `onSuccess` never runs.
- After changing routes, start `npm run dev` once: only the dev server rewrites the client's route list (`.adonisjs/client/registry`), not `build` or the tests.
- `MonthSwitcher` (`components/month_switcher.vue`) is shared with `PeriodPicker`, the dates of `/reports` and `/transactions`. Limits are saved for calendar months, so this page has no date range.

## Limit alerts and the worker

An expense that reaches a limit goes through these steps:

1. `app/services/ledger/ledger_service.ts` calls `queueLimitCheck` after every write that can raise a total. It adds a `limit_checks` row in the same transaction and, after the commit, dispatches the `CheckLimits` job with the row's id. **Any new code that writes an expense outside the ledger must call it too.**
2. The worker runs `runLimitCheck(id)` (`app/services/planning/limit_check_service.ts`): in one transaction it saves the `notifications` with one `notification_recipients` row per current member of the expense's household (`saveAlert`, shared with reminders, always takes its `recipients`), and `done_at`. It looks at current totals, not those when the expense was saved.
3. `deliverAlerts(alerts)` in `app/services/alerts/alert_delivery_service.ts` runs after that commit. Live messages and web push go there. It never throws, is called once and is not retried; web push makes up for that with its own rows (see [notifications.md](notifications.md)).

- Never await a dispatch while saving: with Redis down it takes about 10 seconds to fail. The row is what counts. The worker also sweeps unfinished rows at start and every minute without Redis (`SWEEPS` in `app/services/workflows/sweep_service.ts`, where any other sweep goes too), and removes finished ones after 30 days.
- The worker locks the entry before its `limit_checks` row, like deleting an entry does.
- Read alerts with `app/services/alerts/notification_service.ts`. They keep a copy of the names and amounts, since the expense and category can be deleted.
- `config/queue.ts` uses the main Redis connection and its key prefix. `queue:work` is not registered, because it has no sweep. `@adonisjs/queue` is experimental, so keep its version exact.
- Tests replace the queue with `queue.fake()` (`tests/bootstrap.ts`), and nothing is dispatched inside a global transaction. Call `runLimitCheck` or `sweepLimitChecks` to do the worker's part.
