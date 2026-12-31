# Households and invitations

## Households

A person can belong to several households and has one open (`users.current_household_id`), on all their devices. PostgreSQL makes sure that it is one of theirs. Entries, loans, scheduled costs, and categories with the limits on them, belong to a household. Accounts belong to a person, who uses them in all their households: the accounts of a household are those its current members own (`memberIds` in `app/services/household_members.ts`). The savings target and Safe to spend are personal: they cover the person's own accounts in all their households. Limit alerts and reminders of costs go to the members of their household, and reminders of a card to everyone who can see its balance.

- `app/services/households.ts` is the only place that creates, joins and opens households; it throws `HouseholdException` with a `field`. Creating or joining opens the household, a new one gets its built-in categories, and someone without any account, archived ones included, gets a cash account. Both take `{ client }` and lock the person's row first.
- A person can create at most `MAX_HOUSEHOLDS` (5) households, counted by `households.owner_id` in `createHousehold`; joining by invitation is not limited. The owner is the only record of who created one, so passing a household on changes what counts for both people. The limit never stops passing on, as the message would tell the owner how many households somebody owns elsewhere. It only stops the new owner from creating more.
- Services about household data take a `Member` (`{ id, householdId }`), or only a `HouseholdRef` (`{ householdId }`) if no person matters. In a controller it is `memberOf(ctx)`, set by `middleware.household()`. To them, an id from another household does not exist: the same 404 or message as for a missing one. `cardBills` also takes `'all'`, which is only for the worker.
- In tests, `createCategory` and `createPerson` use one default household; `createOtherHousehold` makes another. Both come with the built-in categories.
- Routes with household data go in the group with that middleware in `start/routes.ts`. What must work for someone without a household (confirming an address, logout, notifications, push, live, creating and opening one, answering an invitation) stays outside, and a test lists those routes. On such pages the shared props `householdId` and `entryForm` are null, and the layout shows no menu and no "Add".
- **Every new route and table needs a case in the isolation test** (`tests/functional/isolation.spec.ts`), which fails without one. It sends the ids of another household to every route, and expects the same outcome as for an id that does not exist, none of its data in the answer and none of its rows changed.
  - A route: add one complete request that works to `CASES`, with every id in its path, query and body written as `id('bank')`, a name from `fillHousehold`. A new id field in a validator, or a new id in a query string, needs one as well (the test finds only the first by itself). A route that works signed out goes in `OPEN_ROUTES` with a reason.
  - A service that checks the household again, after its route has looked the id up: no request can show that, so add a call to `SERVICES` there.
  - A table: fill it in `fillHousehold` (`tests/helpers/full_household.ts`), through the services, with `text()` and `money()` for every text and amount.
- **A page belongs to the household it was opened in** (`householdId`). `inertia/lib/household.ts` sends that as `X-Household-Id` with every Inertia request, and the middleware refuses a change when it is missing or not the open one. A plain `fetch` that changes household data must send it too.
- After such a refusal, any other form error, or a partial reload, the page stays in its own household (`openMember`), so a second try is refused as well. So never make `householdId` an `always` prop.
- When a page of another household arrives, `useHouseholdChange` clears Inertia's history and prefetched pages and closes the entry form. That needs encrypted history, which only works over HTTPS and on localhost, so `inertia_middleware.ts` leaves it off elsewhere.
- In tests, `insertEntry` writes an entry without the ledger's checks and fills in its household and owners. `createPerson()` puts everyone in one household, without a cash account. Use `createOtherHousehold()` for a separate one, `createPerson({ household })` to add people to it, `memberFor(person)` for services, and `removePeople(...ids)` in tests that commit. `browser()` sends the household like a tab does (`visit.page.householdId`).

## Former members

Someone who left is a former member: their row in `household_members` stays, with `left_at`, so that old entries keep a real person. For everything else they are a stranger. The rules are under "Leaving, removing and deleting" in docs/PLAN.md.

- **A member is a row with `left_at is null`.** Read them through `household_members.ts` (`memberIds`, `isMember`, `findMemberIds`, `membersOf`, `householdIdsOf`), so that this cannot be forgotten. A query that reads the table itself has to say it.
- Their accounts do not exist for the household: not in lists, choices, totals or filters, nor by id. What stays are old entries, with their name. Load the people of old rows with `withFormer`, which `isFormer` needs. Transformers send `former` (on an account and on `personalFor`) and `createdByFormer`, and the account of a former member is only called "Account", as its name and state are no longer the household's business.
- An entry on such an account cannot be changed or deleted, nor get files (`refusalToChange` in `account_access.ts`), and a loan with such an entry cannot either, but it can be repaid and shared.
- **PostgreSQL refuses every new reference to a former member** (constraint `household_members_not_former`, function `refuse_former_member`), also when a row was being saved while they left: it locks the member's row `for share`. A row that keeps the person it had is never refused. **A new column that names a member needs a foreign key to `household_members` and a trigger with `check_member_is_current`**, in the same migration; `tests/unit/member_references.spec.ts` fails without them. `handler.ts` turns the refusal into words.
- Setting `left_at` makes PostgreSQL remove their rights on accounts in both directions and the loan shares with them (`loan_shares`), and close the household if it was their open one. It refuses that for the owner (`household_members_owner_stays`), and refuses a former member as the new owner. So an owner is always a current member. Only a new household is not checked, as `createHousehold` adds its owner in the same transaction.
- To return, they accept a new invitation: `enter` clears `left_at`. Their rights and shares do not come back, but loans shared with everyone include them again.

**`app/services/leaving.ts` ends memberships**: `leaveHousehold(member)` for anyone but the owner, and `removeMember(userId, member)` for the owner. Both throw `HouseholdException`. Whatever else ends one calls `endMembership(member, client)`, in a transaction, after deciding whether it may.

- An owner who is alone is told that they can delete it instead.
- Leaving again, or after being removed a moment ago, is no error (`repeated`). Removing someone who has just left gives the same words as an id that does not exist.
- `beforeLeaving(member)` says how many open loans of theirs nobody will see once they have left (`onlyLoansLostWith` in `account_access.ts`; a loan shared with someone who stays is not one), and whether an unpaid cost is set to an account of theirs. `/household` sends it as `leaving`, **to that person only**. The owner who removes somebody must never get it, nor any word that depends on it.

`endMembership` returns false for someone who is no member any more. It locks in this order, which is that of a write, with the membership last:

1. The scheduled costs of the household that are set to an account of theirs or are for them, by id. It releases them (`releaseScheduledItems`).
2. Their own accounts, and those that others gave them rights on there, `for update`, by id.
3. Their row in `users`, `for no key update`. Not `for update`: a write that holds the membership also refers to the person, and the two would block each other.
4. Their membership, which is where it waits for writes that name them.

If a cost was given to them after step 1, it goes back to a savepoint, which lets go of all these locks, and starts again. Locking that cost at the end instead would be a deadlock: whoever pays it holds it, and waits for the membership.

Whatever locks people and memberships for another reason takes them in this order too (`lockMembers`), as `setSharing` does.

A caller takes the household's row before all of these, with `lockHousehold` (`households.ts`). That is `for no key update` too, as every write refers to it. It must not hold a user or a membership when it calls. A write that comes first is saved, and one that comes after finds them gone.

In tests, `leave(person)` (`tests/helpers/households.ts`) ends a membership without asking who may. The isolation test runs every route a third time for someone who has left, and the privacy test does so for someone who had every right.

## Passing a household on

`passOnHousehold(userId, member)` (`app/services/passing_on.ts`) is the only place that changes `households.owner_id`. Only the owner can, and only to a current member. The owner before stays a member with the same rights, and can leave after that.

- It locks the household (`lockHousehold`) and asks under that lock who owns it. Leaving and removing take the same lock, so the new owner cannot be gone.
- **Every invitation without an answer gets the new owner as `invited_by`**, those that are too old as well. The links stay valid. The answer then goes to the new owner, and only they see, send again and cancel. A notification that the owner before had already stays theirs, and so does the name in one that the invited person had.
- Inviting, sending again, cancelling and answering lock the household `for share` first (`keepOwner`), so that no invitation is left with the owner before.

## Deleting a household

`deleteHousehold(typedName, member)` (`app/services/deleting_household.ts`) deletes the household for its owner, once they are its only current member. It throws `HouseholdException`: on `name` for a wrong name, on `household` for anything else. A second press gives null and is no error. The route is `POST /household/delete`.

- `eraseHousehold(household, client)` does it without asking who may, for whatever else deletes one. Its caller holds `lockHousehold`, has seen under that lock that the owner is alone, runs the transaction in `retryDeadlocks`, and gives the returned paths to `removeFilesLater` **after the commit**.
- **Balances of former members stay as they are**: `keepBalancesOfFormer` (`balances.ts`) adds what the entries did to their opening balances, with the same sum that every balance is made of. The owner's change, and `beforeDeleting(member)` tells them which, from what to what. `/household` sends that as `deleting`, null for everyone but an owner who is alone. It has nothing about accounts of former members, and its `entries` and `files` count only what the owner can see: a total would tell how many hidden entries there are. The screen has to say that everything else goes too.
- **What goes**: `scheduled_items` (with payments), `transactions` (with files' rows and limit checks) and `loans` are deleted in this order, because the database refuses to lose what they refer to. Everything else goes with the row of the household, by foreign keys that cascade. **A new table with household data needs such a key**, or to be deleted in `eraseHousehold`. `tests/unit/deleting_household.spec.ts` fails for a table that it does not know.
- It locks the household, then in the order of a write: entries, scheduled costs, loans, accounts, categories, the owner (`for no key update`), and their membership last. Whatever else locks rows of a household and also adds rows that refer to it has to lock the household first, `for share`, as the reminders do.
- Some single statements lock many rows in no order (marking all notifications as read, sweeps of the worker). `retryDeadlocks` (`deadlocks.ts`) starts again if it meets one. Leaving and removing run in it too. Passing on needs it not, as it locks only the household and its invitations.
- A request that was running meanwhile finds nothing, or is refused by a foreign key. `handler.ts` turns the latter into words when the household is gone. The worker does nothing for a job whose rows are gone.
- `deleting_login.ts` deletes several at once, so it takes the locks itself and calls the second half, `eraseLocked`. **A new lock belongs in both.** Accounts of someone who has deleted their login get no new opening balance.
- Tests: `leftFamily()` (`tests/helpers/household_to_delete.ts`) is a household with every kind of money, whose two former members use the same accounts elsewhere.

## The screens

`/household` (`inertia/pages/households/show.vue`) has all of it: `components/households/member_list.vue` (the owner removes and passes on), `leave_household.vue`, and `delete_household.vue`, which also tells an owner with other members what to do first. Removing, passing on and leaving ask with `confirm_action.vue`. Their refusals are `error` flashes; those of deleting are form errors on `name` and `household`, shown in the dialog.

- The page's partial reload asks for `householdId` too. Someone who was removed gets the props of another household of theirs, and the page has to know, so that it does not show them under the old name. A dialog that is open closes then.
- **Former members are marked in words**, with `formerLabel` (`inertia/lib/entries.ts`), from `former` and `createdByFormer`. Their account is "Account of <name> (former member)" (`useAccountNames`), never by a name. Saved alerts keep their words.
- The list of entries names a former member in its person filters only when the address already has their id (`formerChosen` in `app/services/transactions.ts`), and only if an entry that the person can see names them. The entry form keeps the former member that a saved cost is for.
- A change sent from a page of a household that someone has left, or was removed from, is refused with the same words as one from a page of any other household than the open one (`household_middleware.ts`), which name both cases. The isolation test asks for that. Someone with no household left is told on `/households/create` that nothing was saved.

`/account` (`inertia/pages/account/show.vue`, `components/account/delete_login.vue`) is the page of one's own login. The user menu links to it, and so do `/households/create` for someone without a household and `/verify-email`. Its layout (`layouts/own_login.vue`) is the app's, but the plain card for the unconfirmed, as the menus of the app lead to closed routes. There is no way to change a password in the app, so it links to the mail for a forgotten one. A household that is in the way is opened with `households.open`, and then `/household`. Errors of deleting come on `password`, `household`, `form` and `expired`, all shown in the dialog.

## Deleting a login

`deleteLogin(user, password, ip)` (`app/services/deleting_login.ts`) follows "When someone deletes their login" in docs/PLAN.md, in one transaction over all households of that person. The routes are `GET /account`, `POST /account/delete` and `GET /account/deleted`; they need neither a household nor a confirmed address. `beforeDeletingLogin(user)` says what will happen, for that person only: `deletes`, `leaves` and `blockedBy`. Its `entries` count only what they can see, in their lists or on a loan, in the open and other households, and nothing says how many go from those they have left.

- **What goes from households where others stay** is decided by `onlyEntriesGoingWith` and `onlyLoansGoingWith` (`account_access.ts`): no account of anybody else who still has a login is on either side, whether a member or not, and no other current member can see it. An expense is seen by everyone, so it stays. A loan goes or stays with all its entries, so it stays if another current member recorded one of them, or it is shared with one. **When you change who can see an entry, change these too.**
- **The row in `users` stays** with `deleted_at`, "Deleted person", a null email and a password that nothing matches. The model says that `email` is a string, as every other row has one: look at `deletedAt` before you use the email of somebody loaded by id, and use `displayName` for a name.
- **PostgreSQL keeps it so** (constraint name `users_not_deleted`, function `refuse_deleted_person`): a deleted row cannot be changed, and no new row can belong to that person. The triggers lock the person `for share`, so a request that was running waits and is then refused, which `handler.ts` turns into words. **A new table with rows of a person needs such a trigger**, and has to be emptied in `erasePersonal`. `loan_shares` needs neither: leaving empties it, and it takes current members only. No foreign key to `users` may cascade for this: the row is never deleted.
- `lockPerson` and `lockUser` do not find a deleted person, which is a 404.
- Accounts stay as archived rows called "Account", with zeros. Nobody sees them.
- **A new column with a copy of a name or address** has to be cleaned in `forgetNotifications` or beside it. A test in `deleting_login.spec.ts` searches every column of every table for both.
- **Invitations to the address** (`forgetAnswered` in `invitations.ts`): only those that they answered lose it, and are then to `DELETED_NAME`, which `invitationsOf` shows one by one. The others stay untouched, or the inviter would learn that there was an account. An answered one that the list did not show is deleted.
- Locks are in the order of a write, each kind of row for all households at once, by id: households (`for no key update`, also those they had left), entries, scheduled costs, loans, accounts, categories, the person, and their memberships last, but for the invitations to the address after that. Then it looks again for households, entries, costs and loans that were added meanwhile. If there are any, it rolls back and starts again, as locking them now would be out of order. A password that was changed since it was checked stops it.
- After the commit: the files (`removeFilesLater`), sessions and live streams (`endSessions`) and OneSignal (see [accounts-and-email.md](accounts-and-email.md)).
- Tests: `benEverywhere()` (`tests/helpers/deleted_login.ts`) is someone with a household of each kind. `deleting_login_races.spec.ts` has everything that can happen at the same moment, in both orders.

## Invitations

`app/services/invitations.ts` is the only place that invites (`invite`), sends again, cancels, answers (`answerInvitation`) and lists; it throws `InvitationException` with a `field`. Only the owner of a household (`households.owner_id`) invites and sees who is invited, on `/household`; other members see the members.

- An invitation is for an email address. **Nothing may tell the inviter whether it has an account**, before it is answered, or that others invited it too. So `invite` never looks the address up in `users`: it compares it with the members of the household, and does the same for every address. A former member can be invited like a stranger. What differs goes into `afterAnswer`, as the mail does.
- `outcome` is null until it is accepted, declined or cancelled. Being too old is not stored (`statusOf`). One row per household and address can have no outcome, so inviting again renews one that is too old. Sending again replaces the hash and starts the 7 days again. A new row is made after an answer or a cancellation, and the list shows the latest of each address.
- **To answer, the person's own address must be the invited one, and be confirmed or have the hash of the link**, which then confirms it. To anyone else the invitation does not exist. The same answer again changes nothing, another is refused. The answer goes by the invitation's id, not by the latest link in the session.
- The link works like the one that confirms an address: `GET /invitation/link` keeps the hash (`app/services/invitation_links.ts`), which stays through signing in, registering and logging out, and `/invitation` has the buttons. Without the link, confirmed people answer on `/households/create` and `/household` (`received_invitations.vue`).
- Lock order: the household `for share`, the person, the invitation, then what joining adds. Inviting, sending again and cancelling lock only the household and the invitation, and must never lock a person after it. An answer also locks the inviter's row, by saving their notification, so it takes the lower id of the two people first.
- Limits: 3 a day per inviter and address, 10 an hour and 30 a day per inviter, 20 a day per household, 30 an hour per network. The inviter is told about these. One address gets 5 mails a day and 10 a week from everyone together; beyond that the mail is left out and only logged, so the screens never promise that a mail was sent.
- The mail has no household or inviter name in it, as those could carry a link or a message to strangers. It has the inviter's confirmed address, or "Someone" if that is an unusual one (`plainAddress`). The page of the link shows the names.
- **Notifications** (`app/services/invitation_alerts.ts`): `notifyInvited(id)` tells the invited person if a confirmed account uses the address. It runs after the answer, like the mail, never in the transaction that invites, or the time that takes would tell who has an account. It can run at any time and twice at once: a unique index allows one `invited` per invitation, so sending again or renewing adds none, and the old one can be answered again. The worker's sweep finds the open invitations that nobody was told of.
- One person is told of 5 invitations a day and 10 a week, from everyone together. The others wait for the sweep, and are on `/household` and `/households/create` meanwhile. This is only logged.
- `invite_accepted` and `invite_declined` go to whoever invited, or to the owner now if the household was passed on, saved in the transaction of the answer. A decline has the address only, not the person's name. Answering also marks the person's own `invited` as read.
- The list reads how an invitation stands from the invitation, not from the notification. It has Accept and Decline while it is open, and its status after that. An open list does not change when the owner cancels; the click then says so.
- Tests await `invitationsSettled()` (`tests/helpers/invitations.ts`) before their rollback.
