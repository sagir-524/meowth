# Family budgeting app: goals, steps and architecture


## Goals

The app gives a household of two or three people one place to see where money goes and how much can be saved.

1. Record earnings and spending quickly, ideally from a phone.
2. Group spending by category and compare it month to month.
3. Set a predefined limit for each category, get alerted on every expense once it is reached, and track the savings.
4. See upcoming scheduled costs before they are due.
5. Track money lent to others and money borrowed, until it is settled.
6. Work well on phones, tablets and desktops through a responsive, English-only interface.

The first version leaves out multiple currencies, bank or bKash syncing, investment tracking, public sign-up, offline entry and other languages.

## Features and money rules

Seven features cover the goals, and a few accounting rules keep their totals honest.

| Feature | What you can do |
| --- | --- |
| Accounts | Keep balances for bank, mobile wallets and each person’s cash, and amounts owed on credit cards. Everyone sees every account, but only its owner changes it |
| Transactions | Log income and expenses with amount, date, category, account, note and optional images or documents |
| Categories | Create your own, with subcategories such as Food → Groceries |
| Budgets and savings | Set a default monthly limit per category, change it for any month, and see spent, remaining and saved |
| Limit alerts | Notify everyone, in the app and by web push, for each expense in a category at or over its limit |
| Scheduled costs | Add rent, bills and subscriptions, then mark each one paid |
| Loans | Record who, how much, which direction, repayments and due date |

- Lending and borrowing are not spending or income. They change balances but stay out of category reports.
- Moving money between your own accounts is a transfer, counted once in neither income nor expense.
- A scheduled cost becomes an expense only when you mark it paid.
- Savings for a category are its limit minus what was spent. Overspending shows as a negative figure.
- **Safe to spend** is bank, wallet and cash balances minus unpaid scheduled costs this month, the full amount owed on cards and your savings target.

## Cash and credit cards

Cash and credit cards are accounts of their own, so money moving between them is never counted as spending twice.

| What happens | How it is recorded |
| --- | --- |
| Buy with cash | Expense from that person’s cash account |
| Withdraw from an ATM with a debit card | Transfer from bank to cash |
| Give cash to a family member | Transfer between cash accounts |
| Buy with a credit card | Expense from the card, which raises the amount owed |
| Pay the card bill, in full or in part | Transfer from bank to the card |
| Withdraw cash on a credit card | Transfer from the card to cash |
| Pay withdrawal fees, card fees or interest | Expense under Bank charges |

- The entry screen preselects the cash account of the person logging, and they can change it.
- To check cash, enter the amount counted. Any shortfall is recorded as an expense under Unrecorded cash, and any extra as income under the same name.
- Each card has a credit limit, statement date and due date. It shows the amount owed and the credit still available.
- A reminder is sent by web push before a card payment is due.
- A card’s credit limit is separate from the category limits.

## Limit alerts

A limit warns but never blocks: expenses can still be logged, and each one at or over the limit notifies everyone.

1. Each expense category has a default limit that applies every month unless you override it.
2. An expense in a subcategory counts toward its own limit and its parent’s. Each limit alerts separately.
3. Adding or editing an expense queues a check of that month’s total for its category.
4. If an added or increased expense leaves the total at or over the limit, all users are notified, including the one who logged it.
5. The alert is saved, shown on open screens and sent by web push to every subscribed device, even with the app closed.

Each person allows notifications once on each device. On iPhone and iPad (iOS 16.4 or later), the app must first be added to the Home Screen.

## Attachments

Any log entry, including a loan repayment, can carry images or documents, and none are required.

- A phone user can take a photo of a receipt or choose a file.
- Files are stored in a folder set by an environment variable, on a persistent volume in production, with their details in PostgreSQL.
- Only signed-in users can open them.
- Proposed limits: images and PDF or office documents, up to 10 MB each.

## Login and security

Family members sign in with email and password, using server sessions stored in Redis.

- There is no public sign-up, so the starter kit’s signup page is removed.
- Accounts are created, and passwords reset, with a command run on the server.
- Passwords are stored only as hashes. The session cookie is secure and HTTP-only.
- Forms have CSRF protection, repeated failed logins are limited, and “Remember me” is available.
- Attachments and the live alert channel require a signed-in user.
- Logging out stops push alerts to that device.

## Architecture

One AdonisJS v7 codebase serves the Vue screens and runs the background jobs. A worker process runs limit checks, web push and reminders through [AdonisJS Queue](https://docs.adonisjs.com/guides/digging-deeper/queues). Live alerts reach open screens as server-sent events through [Transmit](https://docs.adonisjs.com/guides/digging-deeper/transmit).

Money calculations sit in services, so every screen gets the same figures.

| Data | Holds |
| --- | --- |
| Users | Family members and their logins, all with equal access except to each other’s accounts |
| Accounts | Owner, name, type, opening balance. Cards also have a limit, statement date and due date |
| Categories | Name, income or expense, parent, default limit |
| Transactions | Amount, date, type, account, category, who entered it |
| Attachments | Transaction, file name, type, size, storage path |
| Budgets | Category, month, overriding limit |
| Scheduled items | Amount, frequency, next due date |
| Loans | Person, direction, amount, date, due date, linked repayments (status is worked out from them) |
| Notifications | Expense, category, month, total, limit, who has read it |
| Push subscriptions | User and the address of each subscribed device |

The household shares these records. Amounts are stored as whole paisa to avoid rounding errors.

## Development and Docker

- Locally, Docker Compose runs PostgreSQL and Redis. The web app and worker run on the host with hot reload.
- One Dockerfile builds an image that can run as the web app or the worker.
- Passwords and keys, including the web push (VAPID) keys, stay in environment variables outside the code.
- Deployment is out of scope for now. Web push needs HTTPS outside localhost, and a reverse proxy must not compress the live event stream.

## Interface

- Components come from shadcn-vue, styled with Tailwind.
- Light, dark and system themes are available. System is the default until the user changes it.
- Every screen is responsive, from phones to desktops.

## Build steps

Build in seven steps, so the family can start logging real entries after the second.

1. **Setup and login.** Create the project with PostgreSQL, Redis and Docker Compose, and add the family accounts without public sign-up. Done when each person can sign in locally.
2. **Accounts, categories and transactions.** Done when income, expenses and transfers, including cash and credit cards, with or without attachments, can be entered comfortably on a phone and a desktop.
3. **Dashboard and reports.** Done when monthly spending by category matches the entries.
4. **Limits, savings and alerts.** Done when every expense at or over a limit reaches a second device, with the app open or closed.
5. **Scheduled costs.** Done when a daily job sends reminders for scheduled costs and card payments, and marking an item paid records an expense.
6. **Loans.** Done when repayments reduce the outstanding amount without affecting spending reports.
7. **Docker image.** Done when one image runs both the web app and the worker against PostgreSQL and Redis.

Before relying on it, test the balance, limit, loan and credit card calculations.

## Assumptions

The household shares one budget in BDT, and every member can see everything through their own login. They can change everything too, except the accounts of others: only the owner can edit, archive, restore, delete or cash count an account. Anyone can still record entries on any account.
