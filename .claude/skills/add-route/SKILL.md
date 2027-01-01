---
name: add-route
description: Use when adding or changing a route, page, controller action or form endpoint in Meowth.
---

# Add a route

Read `docs/guide/architecture.md` and the guide of the area first.

1. **Service**: the rules and the work go in `app/services/<area>/`, taking a `Member`. Write its unit test first.
2. **Validator** in `app/validators/`, with messages for people.
3. **Controller**, then the route in `start/routes.ts`: in the group with `middleware.household()` for household data, outside it only if it must work without a household.
4. **Page** in `inertia/pages/`. A new top-level area gets one entry in `navItems`.
5. **Regenerate**: start `npm run dev` once, as only it rewrites the client's route list.
6. **Isolation test** (`tests/functional/isolation.spec.ts`): one complete request in `CASES`, with every id as `id('name')` from `fillHousehold`. Signed-out routes go in `OPEN_ROUTES` with a reason.
7. **Privacy test** (`tests/functional/privacy.spec.ts`): a case in `PAGES` or `CHANGES`. A new kind of private figure goes in `SECRETS`.
8. **Queries**: a new page gets a `MOST_QUERIES` test, see the `reduce-queries` skill.
9. Use the `finish-change` skill.
