# What to build next

Agreed on 2027-01-02, in this order. These are ideas, not designs: settle the open questions with the user first. When one is built, its rules go to [PLAN.md](PLAN.md) and it is removed here. What is left before going public is in [HANDOFF.md](HANDOFF.md).

## 1. Faster entry of expenses

**Why:** limits, reports and Safe to spend are only right if everyone logs everything. Today the category is chosen each time, and the account starts as one's own cash.

- Typing a note suggests the category and account used with it last time.
- The most frequent expenses are one tap away in the form, so that only the amount is left to type.
- "Add again" on an entry in the list opens the form with its values, dated today.

**Keep in mind:** suggest only from entries that the person recorded, and only accounts they may still use. Extend the entry form, and keep `GET /entry-form` light.

## 2. Scheduled income and transfers

**Why:** only costs can be scheduled. A salary, a monthly DPS deposit or money for family cannot.

**Open:** whether expected income counts in Safe to spend (today it has only money that is there), and who sees scheduled income and transfers, as both are private where costs are not.

## 3. Savings goals

**Why:** there is one monthly savings target, but no goal such as "Eid: ৳30,000 by March" with its progress.

**Open:** whether a goal is an account of its own, or a share of the balances; whether a household can have one together; how it goes with the monthly target and Safe to spend.

## 4. CSV export

**Why:** people should be able to take their data with them. Have it before going public.

**Keep in mind:** export what the list of entries shows, with its filters and rights. Text that starts with `=`, `+`, `-` or `@` must not run as a formula in a spreadsheet. The privacy page has to mention it.

## 5. Settle up

**Why:** "Who paid" shows what each member paid, but not who owes whom.

**Open:** how costs are split (equally, or by shares), from which date, whether a payment between members is a transfer or a kind of its own, and how it can be turned off, as many households do not split costs.

## Later

- Automatic browser tests. There are none yet.

Not planned: bank or bKash syncing (ruled out in PLAN.md) and reading receipts automatically.
