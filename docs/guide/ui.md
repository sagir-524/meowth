# Interface, dashboard and charts

## UI

Every page must work at 375, 768 and 1280 px, in light and dark, without sideways scrolling or console errors.

Tailwind 4 (through `@tailwindcss/vite`) and shadcn-vue (new-york, neutral, lucide icons from `@lucide/vue`). Components live in `inertia/components/ui/` (generated, so lint and prettier skip it), `cn` is in `inertia/lib/utils.ts`, and theme tokens are in `inertia/css/app.css`. To add a component, run from the repo root (`components.json` uses the `~/` path in the root `tsconfig.json`):

```sh
npx shadcn-vue@2.9.0 add <name>
grep -rl 'from "cn"' inertia/components/ui | xargs -r sed -i 's#from "cn"#from "~/lib/utils"#'
npm uninstall cn
```

The last two lines are required: the registry imports from the `cn` package, which this project does not use. Also check `git diff package.json` for dependencies you did not expect.

Dates are chosen with `inertia/components/date_picker.vue` (shadcn's calendar in a popover), never `<Input type="date">`. It takes and gives `YYYY-MM-DD` text, "" for none. Give it the server's `today`: the calendar's own mark for today follows the browser's time zone, so the picker hides it while that is another day than in Dhaka.

The theme preference (`light`, `dark` or `system`, the default) is in the `app_theme` cookie. The server validates it (`app/services/system/theme.ts`), an inline script in `inertia_layout.edge` (with the policy's nonce) sets the `.dark` class before first paint, and `inertia/composables/use_theme.ts` handles changes.

A page whose list has nothing in it yet shows `components/empty_state.vue`, with what to do about it.

A button that cannot be taken back is `destructive`, at least 44 px high on a phone, never focused first, and disabled while it sends. Its dialog returns focus to the button (`components/confirm_action.vue`, for every question before something that is hard to take back), unless the form it was asked from closes with it, which then returns focus itself. `useConfirm` (`inertia/composables/use_confirm.ts`) holds what is being asked and whether its request is running, also when a form has to close first; a button that asks nothing takes `useRequest` from beside it. A person who has left a household is marked in words, never by colour alone (see [households.md](households.md)).

## Dashboard and reports

- Figures come from `app/services/ledger/report_service.ts` (income and expense entries only) and the accounts service. Pages do not add up money; changes between months come from the services too.
- `/reports` reads `month` and `kind` from the URL with `readReportFilters`, which ignores bad and future months. `from` and `to` go before `month` (`readPeriod` in `app/validators/period.ts`, which the list of entries uses too): from 1901 on, at most 10 years, and not starting after today, though it may end later. Anything else is ignored. `month` is then null in the props, and `period`, `previous` and `next` have the dates. The 12-month chart keeps to whole months. The dates are chosen with `components/period_picker.vue`, which the list of entries shares and which has the same limits as `readPeriod`. Its `previous` and `next` come from `aroundPeriod` (`app/utils/dates.ts`), and `setDates` (`inertia/lib/months.ts`) puts dates into an address. Category links open the list with `category` and the same month or dates, and that total must equal the report's figure.
- Charts are Unovis (`@unovis/vue`) inside the shadcn `ChartContainer`, used only by the reports page so that other pages do not load them. Use `useChartTooltip` and `chart_tooltip.vue` rather than Unovis's tooltip, which closes when a finger is lifted. Give every chart an accessible name and a table with the same figures.
- Series colours are the tokens `--chart-income`, `--chart-expense` and `--chart-personal` (household and personal costs in "Who paid") in `inertia/css/app.css`, used as `var(...)` so that charts follow the theme. Do not colour a change as good or bad. Give `ChartContainer`'s config no colours (see Content-Security-Policy in [architecture.md](architecture.md)).
- "Who paid" (`/reports`, after the categories, `who_paid_chart.vue` and `who_paid_table.vue`) and its dashboard block show `contributions` as it is, with no adding up in Vue. The chart's labels are cut short, so there the mark is "(former)", after the shortened name. Both are left out in a household of one; the dashboard block also when nothing was spent. "Spent on them" opens `/transactions?for=<id>` with the same month or dates, but that list only has entries on accounts the viewer may see, so for someone without those rights it can total less than the figure.
- `compactTaka` (K, L, Cr) is for axis labels only.
- **Pages have a limit on their queries** (`MOST_QUERIES` in the functional tests, counted with `queriesOf` of `tests/helpers/queries.ts`), as each is a trip to the database. The number must not grow with what is in the household. Before raising a limit, see if a query can go.
- `entry_days.vue` lists entries under day headings, on the dashboard and the transactions page.
