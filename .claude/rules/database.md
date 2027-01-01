---
paths:
  - 'database/**'
  - 'app/models/**'
---

# Database

- The app is live: change tables only through a **new** migration, never an old one, and keep `down()` working. Use the `change-database` skill.
- `database/schema.ts` is generated. Overrides go in `database/schema_rules.ts`, with `oneOf` for a column of a few values.
- A model has a relation for every foreign key. Relations know no rules, so read members, rights, entries and loans through the services.
