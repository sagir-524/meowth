# Meowth: what the app does and its rules

These are the requirements of the app as it is built. How the code does it is in `docs/guide/`, and what is left before launch is in `docs/HANDOFF.md`. When a decision changes a rule here, change it here too.

## Goals

The app gives each household one place to see where money goes and how much can be saved.

1. Record earnings and spending quickly, ideally from a phone.
2. Group spending by category and compare it month to month, or from one payday to the next.
3. Set a predefined limit for each category, get alerted on every expense once it is reached, and track the savings.
4. See upcoming scheduled costs before they are due.
5. Track money lent to others and money borrowed, until it is settled.
6. Work well on phones, tablets and desktops through a responsive, English-only interface.

Amounts are in BDT. The app leaves out multiple currencies, bank or bKash syncing, investment tracking, offline entry and other languages.

## Features and money rules

These features cover the goals, and a few accounting rules keep their totals honest.

| Feature             | What you can do                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts            | Keep balances for bank, mobile wallets and each person’s cash, and amounts owed on credit cards. Accounts are private to the owner, who can give other members access |
| Transactions        | Log income and expenses with amount, date, category, account, note and optional images or documents                                                                   |
| Categories          | Create your own, with subcategories such as Food → Groceries                                                                                                          |
| Budgets and savings | Set a default monthly limit per category, change it for a single month, and see spent, remaining and saved. Set your own savings target                               |
| Limit alerts        | Notify every member of the household, in the app and by web push, for each expense in a category at or over its limit                                                 |
| Scheduled costs     | Add rent, bills and subscriptions, then mark each one paid                                                                                                            |
| Loans               | Record who, how much, which direction, repayments and due date, and share a loan with members                                                                         |
| Households          | Create several, invite people by email, and switch between them                                                                                                       |
| Who paid            | Mark an expense as the household’s or one person’s, and see what each member paid                                                                                     |

- Lending and borrowing are not spending or income. They change balances but stay out of category reports.
- Moving money between accounts, your own or another member’s, is a transfer, counted once in neither income nor expense.
- A scheduled cost becomes an expense only when you mark it paid.
- Reports cover a month, or any first and last day, as not everyone is paid on the first. A range is compared with the one just before it: whole months (such as the 28th to the 27th) with as many months, any other with as many days. The list of entries takes the same dates, or all time. Limits, the savings target and the dashboard stay monthly.
- Savings for a category are its limit minus what was spent. Overspending shows as a negative figure.
- **Safe to spend** is your bank, wallet and cash balances minus your unpaid scheduled costs up to the end of this month (overdue ones too), the full amount owed on your cards and your savings target.

## Cash and credit cards

Cash and credit cards are accounts of their own, so money moving between them is never counted as spending twice.

| What happens                               | How it is recorded                                  |
| ------------------------------------------ | --------------------------------------------------- |
| Buy with cash                              | Expense from that person’s cash account             |
| Withdraw from an ATM with a debit card     | Transfer from bank to cash                          |
| Give cash to a family member               | Transfer between cash accounts                      |
| Buy with a credit card                     | Expense from the card, which raises the amount owed |
| Pay the card bill, in full or in part      | Transfer from bank to the card                      |
| Withdraw cash on a credit card             | Transfer from the card to cash                      |
| Pay withdrawal fees, card fees or interest | Expense under Bank charges                          |

- The entry screen preselects the cash account of the person logging, and they can change it.
- To check cash, enter the amount counted. Any shortfall is recorded as an expense under Unrecorded cash, and any extra as income under the same name.
- Each card has a credit limit, statement date and due date. It shows the amount owed and the credit still available.
- Reminders of a card payment are sent like those of scheduled costs.
- A card’s credit limit is separate from the category limits.

## Limit alerts

A limit warns but never blocks: expenses can still be logged, and each one at or over the limit notifies the whole household.

1. An expense category can have a default limit, which applies every month unless you override it. Changing it leaves past months as they were.
2. An expense in a subcategory counts toward its own limit and its parent’s. Each limit alerts separately.
3. Adding or editing an expense queues a check of that month’s total for its category.
4. If an added or increased expense leaves the total at or over the limit, all members of the household are notified, including the one who logged it.
5. The alert is saved, shown on open screens and sent by web push to every subscribed device, even with the app closed.

Each person allows notifications once on each device. On iPhone and iPad (iOS 16.4 or later), the app must first be added to the Home Screen.

## Reminders

Scheduled costs and card payments are reminded of from 08:00 Bangladesh time, 3 days before they are due and on the day itself. Reminders are saved in the app and sent like limit alerts.

## Attachments

Any log entry, including a loan repayment, can carry images or documents, and none are required.

- A phone user can take a photo of a receipt or choose a file.
- Files are stored in a folder on a persistent volume, or in a private bucket of an S3 store, as an environment variable says, with their details in PostgreSQL. They are only opened through the app, never by a link to the store.
- When the store is not available, files cannot be opened or added. Everything else works, and an entry can be saved without files.
- Only signed-in people who can see the entry can open them.
- Images, PDF and office documents, up to 10 MB each and 10 for an entry. The type is decided by the content.
- The files of a household can take up to 500 MB together, and there is a limit for the whole app. Deleting files or entries makes room. Files on entries that nobody there can change, as someone with an account in them has left, count for the app only, until that person is back. Only the owner sees how much is used, roughly, as it counts files of entries that they may not see.
- A person can send files 60 times an hour and 300 times a day. Entries without files are not limited.

## Login and security

People sign in with email and password, using server sessions stored in Redis.

- The terms (`/terms`) and the privacy page (`/privacy`) are open to everyone. Registering accepts the terms, without a checkbox. Both say what the app does, so a change of a rule here can change them too.
- Anyone can register. An email address must be verified before it can be used to create or join a household.
- A forgotten password is reset by email, or with a command run on the server.
- Passwords are stored only as hashes. The session cookie is secure and HTTP-only.
- Forms have CSRF protection, repeated failed logins are limited (an IPv6 `/64` counts as one address), and “Remember me” is available.
- Attachments and the live alert channel require a signed-in user.
- Logging out stops push alerts to that device.

## Architecture

One AdonisJS v7 codebase serves the Vue screens and runs the background jobs. A worker process runs limit checks through [AdonisJS Queue](https://docs.adonisjs.com/guides/digging-deeper/queues). A sweep every minute makes the reminders and retries limit checks and web push that failed. Live alerts reach open screens as server-sent events through [Transmit](https://docs.adonisjs.com/guides/digging-deeper/transmit).

Money calculations sit in services, so every screen gets the same figures.

| Data                | Holds                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Users               | People, their logins and whether their email address is confirmed                                                 |
| Households          | Name and owner, with their members and invitations                                                                |
| Accounts            | Owner, name, type, opening balance. Cards also have a limit, statement date and due date                          |
| Account permissions | What a member may do with another person’s account, per household                                                 |
| Categories          | Household, name, income or expense, parent, default limit                                                         |
| Transactions        | Household, amount, date, type, accounts, category, who entered it, who it was for                                 |
| Attachments         | Transaction, file name, type, size, storage path                                                                  |
| Budgets             | Category, month, overriding limit                                                                                 |
| Savings targets     | Person, amount, the month it starts                                                                               |
| Scheduled items     | Household, amount, frequency, next due date                                                                       |
| Loans               | Household, person, direction, amount, date, due date, linked repayments (status is worked out from them)          |
| Loan shares         | Which members a loan is shared with and may manage it. "Everyone" is a setting of the loan                        |
| Notifications       | Limit alerts, reminders, invitations and loan news, with a copy of their names and amounts, and who has read them |
| Push subscriptions  | User and the address of each subscribed device                                                                    |

Members of a household share its records, within the rules under Households and permissions. Amounts are stored as whole paisa to avoid rounding errors.

## Development and Docker

- Locally, Docker Compose runs PostgreSQL, Redis, SeaweedFS (S3) and Mailpit, which catches all mail. The web app and worker run on the host with hot reload.
- In production, Docker runs the web app and the worker from one image, which is built on the server.
- Passwords and keys, including the web push (VAPID) keys, stay in environment variables outside the code.
- `docs/guide/operations.md` has the steps of a release. The first one is still to come, see `docs/HANDOFF.md`. Web push needs HTTPS outside localhost, and a reverse proxy must not compress the live event stream.

## Interface

- Components come from shadcn-vue, styled with Tailwind.
- Light, dark and system themes are available. System is the default until the user changes it.
- Every screen is responsive, from phones to desktops.

## Households and permissions

A person can belong to several households. Their accounts are theirs, work in all of their households and have one real balance. Members see every expense of their household, but income and transfers only on accounts they can view or that they recorded themselves.

**What belongs where**

| Person                                  | Household                                                                   |
| --------------------------------------- | --------------------------------------------------------------------------- |
| Accounts, savings target, Safe to spend | Categories, limits, entries, scheduled costs, loans, reports, contributions |

**Permissions** (given per household; the owner always has all three; only the owner deletes the account or changes access)

| Switch       | Allows                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| See balance  | Balance, card debt, and the account's income, transfers and loan entries                                                                                    |
| Add expenses | Recording expenses and income on it, and transfers or loan money out of it                                                                                  |
| Manage       | Edit, archive, restore. Without "See balance", the opening balance is hidden and left unchanged, and cash count is refused, because both reveal the balance |

- **An account without any of the three is private.** Other members do not see it among the accounts, in filters or in any message. An entry, loan or scheduled cost that they see shows it as "Private account", with whose it is but not its name or type. Any of the three shows its name.
- **Transfers** need rights on the account the money leaves. They can go to any active account of a member. A private one is offered there as "Private account" of its owner, so members can tell that it exists.
- **Changing or deleting an entry** needs "Add expenses" on the account the money left, or on the receiving account if it is income. Moving an entry needs it on the old and the new account.
- **Visible entries in a household:** all its expenses, its entries on accounts you can view, and entries you recorded.
- **Entries from other households:** the entry list filtered by an account you can view also shows them as "Other household", with only date, direction and amount. If you belong to that household too, you see its name.
- **Safe to spend and savings are personal.** They cover your own accounts in all households: your money, minus your card debt, your savings target, and unpaid scheduled costs that are set to your accounts or that you added without an account.
- **Household reports:** net covers only accounts you can view, for income and expenses alike, and says so when some are hidden.
- **Loans** have rules of their own, under Loans and sharing.
- **Alerts:** limit alerts and scheduled costs go to that household's members. Loan news goes to people who see the loan. Card reminders go once to each person who can view the card. Alerts name their household if you have several.
- **Who paid:** a contribution belongs to the owner of the account that paid, whoever recorded it.
- **Personal costs** still count in category limits and total spending. "Household" is preselected. Personal needs a member, who may differ from the payer.
- **Invitations:** only the household's owner invites. They last 7 days, and only the invited, verified email can answer.
- **Limits:** a person can create 5 households, and joining others does not count. One that is passed on to them counts, but is never refused. A person can have 50 accounts, archived ones included. Whoever has none at all gets a cash account with a household.

| When                                          | Notified in the app, live and by push               | Also by email |
| --------------------------------------------- | --------------------------------------------------- | ------------- |
| Someone with a verified account is invited    | The invited person, who can accept or decline there | Yes           |
| Someone without a verified account is invited | Nobody until they verify that email, then as above  | Yes           |
| The invitation is accepted or declined        | The owner of the household                          | No            |
| A loan is shared with somebody                | Those who could not see it before                   | No            |
| A repayment of a loan is recorded             | Everyone who sees the loan                          | No            |

Nobody is told of what they did themselves. Changing or deleting a repayment notifies nobody, and someone who joins later gets no notification for loans already shared with everyone. News of a loan is hidden from whoever cannot see the loan now, and goes when the loan is deleted.

**Loans and sharing**

- **A new loan is private.** It is then seen by whoever added it (its creator) and by members who can view an account it used. A loan from before the app used none.
- **Sharing:** a loan can be shared with members by name, or with "Everyone, also people who join later".
- **Shared means** seeing the whole loan, with all repayments and files, and recording repayments on accounts where the person has "Add expenses". Its entries on accounts that they cannot view are shown on the loan, not in their list of entries.
- **Manage** is set per person. It adds editing the person, due date and note, and changing the sharing. With "Add expenses" on the account too, it also allows changing the amount, date, direction, account and files, and deleting the loan.
- **The creator always has every right** on the loan, and cannot be removed or limited by a manager. The amount, date, direction, account, files and deletion need "Add expenses" for them as well.
- **The owner of the account the loan was made from can manage it too**, so that nobody is locked out of correcting their own balance. "Add expenses" on that account alone does not allow editing the loan.
- Only those who can manage a loan see who it is shared with. Others see who added it.
- **Changing or deleting a repayment** needs "Add expenses" on its account, as for any entry.
- When sharing stops, whoever can see the loan through an account still does. So does whoever recorded a repayment on their own account, also for a loan from before the app.

## Leaving, removing and deleting

Someone who left is a **former member**. Their row in `household_members` stays, with the time they left, so old entries keep a real person, and what was spent in past months does not change. For everything else they are a stranger to the household.

**Who may do what**

| Action                 | Who                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| Leave                  | Any member but the owner, who has to pass on the household first, or delete it if they are alone |
| Remove a member        | The owner                                                                                        |
| Pass on the household  | The owner, to a current member. Open invitations then belong to the new owner                    |
| Delete the household   | The owner, once no other current member is left, by typing its name                              |
| Delete one's own login | Anyone, with their password, unless they own a household with other members                      |

So every household always has an owner who is a current member.

**When someone leaves or is removed**

- **Past expenses stay**, in lists, limits and reports, with their name and "former member". "Who paid" shows them in the months in which they paid or something was paid for them, and in no others.
- **Their accounts leave with them**, with the same balances. Nobody left in the household can choose or see them.
- **Income, transfers and loans on their accounts** can no longer be seen by those who stay, except by whoever recorded them, or can see another account in them, and a loan also by those it is shared with. So for a member who could see the balance of such an account, income and net of past months change: that income is gone, and net no longer covers the account.
- **An entry with an account of a former member on either side cannot be changed or deleted** by the household, because that would change a balance that is no longer its business. The same goes for a loan with such an entry; it can still be repaid on other accounts, and who it is shared with can still be changed.
- **Shares of loans with them end**, and do not come back. A loan shared with everyone is theirs to see again if they return. Loans that they added stay shared with the others.
- Rights on accounts go in both directions, in that household only. They do not come back by themselves.
- Scheduled costs stay. One that was set to their account has none after that, so from then on it counts in Safe to spend of the member who added it, and one that was for them personally becomes the household's. None of that household count in their Safe to spend any more.
- Loans they added that no remaining member can see are hidden until they return. Before leaving, they are told of their open ones.
- They lose the household's notifications, and pushes on their way are dropped. If it was their open household, another of theirs opens, or none.
- To return, they need a new invitation. They then are the same member again.
- Nobody may be recorded in a household as the one who entered, paid, received or benefits once they have left it, also when the entry was being saved as they left. PostgreSQL refuses it. Old entries keep whom they have.

**When a household is deleted**, everything in it goes, files too. The owner's own balances change by that, and the page says so first. The balances of former members do not: for each of their accounts, the sum of the deleted entries is added to its opening balance.

- The name is right if it reads the same: capitals and extra spaces do not matter.
- An open invitation is gone, as if it never was. Another household of the owner opens, or none, and they can create one more.
- Former members get no message. They can notice it on their own accounts: those entries are no longer in the list as "Other household", and the opening balance is another one. Their income and spending of a month, which their savings are counted from, lose those entries too.
- As the opening balance has no date, a card bill that is open then can include what was bought in that household after its statement date. The next bill is right again.

**When someone deletes their login**

1. Households in which they are the only current member are deleted, as above.
2. They leave the others, as above.
3. In those, and in households they had left before, the entries that no current member can see and that touch only accounts of theirs are deleted, with their files. Accounts of people who have deleted their login before count as theirs, so what was between two people goes with the second of them. All others stay.
4. Sessions, "Remember me", links, devices, the savings target, and their notifications are deleted. Live streams end. Invitations that they answered lose the address, which becomes "Deleted person"; those that they did not answer stay as they are.
5. What is left of them is "Deleted person", without an address or a usable password, and accounts without a name of their own. The address can register again, as somebody new.
6. Copies of their name and address in notifications of other people go too: the name becomes "Deleted person" and the address is removed. What anybody typed into a note, a loan or a name stays.
7. OneSignal is asked to forget the address, again and again until it has.

- A loan goes or stays with all its entries. It goes if no current member added it or recorded any of its entries, it is shared with no other current member, and none of these entries is on an account of anybody else who still has a login; one from before the app only if they added it themselves, or someone who has deleted their login before. So what is left of a loan never changes for whoever keeps it, and nobody loses sight of a repayment that they recorded.
- A loan from before the app that they added stays if it was repaid on an account of somebody else. If it is shared with nobody, and no repayment was recorded by the owner of its account, nobody can open it any more. Whoever may change entries on that account can then delete such a repayment from the list of entries.
- Scheduled costs of the others stay, without them, as when they leave. Everyone in the household sees those.
- An invitation without an answer keeps the address, whether it is open, too old or cancelled. If it changed or went, whoever sent it would see that the address had an account. It is what the inviter typed, like a note, and goes when the household is deleted. If the address registers again, it can still be answered until it is too old.
- Before it, they are told which households are deleted and left and how many entries go, of those that they can see. That more can go from households they have left is said without a number.
- A wrong password counts as a failed sign-in.
