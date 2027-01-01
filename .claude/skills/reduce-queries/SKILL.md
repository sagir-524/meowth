---
name: reduce-queries
description: Use when a Meowth page is slow or has too many queries, when a MOST_QUERIES test fails, or when a new page needs a query limit.
---

# Reduce the queries of a page

1. **Measure**: `queriesOf` (`tests/helpers/queries.ts`) gives the SQL of everything a page needs, session and shared props included. `Accounts, the number of queries` in `tests/functional/accounts.spec.ts` is the pattern.
2. **Look for**, most common first:
   - The same table read twice by two parts of the page. Read it once and pass it on, as `known` does for `loadDetails`.
   - `preload` of several relations to one table. Use one query for each table.
   - Something nobody shows, or only a dialog needs. Drop it, or load it when the dialog opens.
   - A query in a loop.
   - Totals of the same rows in several reads. Join them in one.
3. **Keep each part deciding for itself.** Pass rows on, never a decision about rights. Leave private figures out in the SQL (`ifViewable`). A rule that then exists twice needs a case in `tests/unit/private_reads.spec.ts`.
4. **Test both**: the number stays the same with more in the household, and is at most `MOST_QUERIES`. Also compare the figures, as a page with fewer queries must show the same.
5. Correct the number if a guide names it: `grep -rn "queries" docs/guide`.
