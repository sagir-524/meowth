---
name: change-database
description: Use when adding or changing a table, column, constraint or trigger in Meowth, or writing a migration.
---

# Change the database

The live version keeps running while a deploy migrates, and real data is in the tables.

1. `node ace make:migration <name>`. Existing rows must stay valid: give a default, or fill the column in the migration. A migration that breaks the running version needs a stop, see `docs/guide/operations.md`; say so to the user.
2. Write `down()` so that it restores what was there, functions and triggers included.
3. Go through what applies:

| The change adds                       | It also needs                                                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A column that names a member          | A foreign key to `household_members` and a trigger with `check_member_is_current`                                 |
| A table with household data           | A key that cascades from the household, or a place in `eraseHousehold`; rows in `tests/helpers/full_household.ts` |
| A table with rows of a person         | A trigger with `refuse_deleted_person`, and a place in `erasePersonal`                                            |
| A copy of a name or address           | Cleaning in `forgetNotifications` or beside it                                                                    |
| A secret                              | Its name in `SECRET` (`app/utils/query_log.ts`)                                                                   |
| A column with a few values            | `oneOf` in `database/schema_rules.ts`                                                                             |
| A foreign key                         | A relation on the model                                                                                           |
| A kind of notification                | A new `notifications_shape_check`                                                                                 |
| Anything new that is stored of people | The privacy page, and its date in `app/services/system/legal.ts`                                                  |

4. `node ace migration:run`, which rewrites `database/schema.ts`. Commit both. The test run rolls back, so it checks `down()`.

`docs/guide/households.md` has the reasons.
