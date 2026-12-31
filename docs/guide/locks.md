# Lock order

Two writes that lock the same rows in a different order can wait for each other for ever. So **every write takes its locks in this order**. It leaves out what it does not need, and locks several rows of one kind by id.

| #   | What                                                        | How                                                                                                                                                                                                          |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | The household                                               | `lockHousehold` for leaving, removing, passing on and deleting. `for share` for what needs its owner to stay, such as inviting, or what locks its rows and adds others that refer to it, as the reminders do |
| 2   | The entry that changes                                      | `lockEntry`, `for update`                                                                                                                                                                                    |
| 3   | The scheduled cost it paid, or the loan it belongs to       | `for update`                                                                                                                                                                                                 |
| 4   | The accounts, those it had included                         | `lockAccounts`, `for share`. A cash count, a change of the account and `setAccess` lock theirs `for update`                                                                                                  |
| 5   | The category                                                | `lockCategory`, `for share`. A change of categories locks them `for update`                                                                                                                                  |
| 6   | The people in `users`                                       | For work on memberships, sharing a loan (`lockMembers`), and whoever is told of something                                                                                                                    |
| 7   | The memberships of the people that the row names            | `isMember`, `for share`. PostgreSQL's triggers do the same for every person in a new row                                                                                                                     |
| 8   | The storage of the household, then the one of the whole app | `checkStorage` in `attachment_service.ts`, only when files are added. Take no lock after it                                                                                                                  |

## Rules

- **Lock the accounts of every `transactions` row that you write**, also when only the amount changes or the row goes. A cash count would miss it otherwise: foreign keys alone do not lock the account then.
- **Ask for rights after the accounts are locked, in a query of its own.** A right that was taken away while the write waited no longer counts.
- **Read what a lock protects after taking it**, also in a query of its own, such as the sum of the repayments of a loan.
- An entry being saved holds account locks and then waits for the person's row (its foreign keys). So whatever locks that row with `lockPerson` must not hold an account lock.
- Lock a person or a household `for no key update` if other rows refer to it meanwhile. `for update` would block every write that does.
- `retryDeadlocks` (`app/utils/deadlocks.ts`) starts a transaction again that met a deadlock. It is for work that locks many rows and can meet a single statement that locks rows in no order, such as marking all notifications as read or the sweeps of the worker.

## Where more is said

- Leaving, and why it waits for the membership last: [households.md](households.md), "Former members"
- Deleting a household or a login, which lock every row of a kind at once, and invitations: also in [households.md](households.md)
- Sharing a loan: [scheduled-and-loans.md](scheduled-and-loans.md), "Loans"
