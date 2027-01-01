---
name: finish-change
description: Use when a change to Meowth is ready to be checked, before saying it is done, committing or pushing.
---

# Finish a change

There is no CI, and a deploy checks nothing, so this is the only check. Keep the output short: show only failures.

1. `npm run lint` and `npm run typecheck`.
2. The tests of what changed while working, and once at the end `npm run test:unit` and `npm run test:functional`, at the same time. Changes to docs only need neither.
3. **A changed screen**: open it at 375, 768 and 1280 px, in light and dark, with the console open. Before starting an instance, see that `SMTP_HOST` in `.env` is `127.0.0.1`, or it sends real mail. Stop what you started.
4. **Docs**, only where the change made them wrong or added a rule:
   - a rule of the app: `docs/PLAN.md`
   - how the code works: the guide of the area
   - a point that is done: remove it from `docs/ROADMAP.md` or `docs/HANDOFF.md`
   - what is stored, shown, logged or sent: `privacy.vue` or `terms.vue`, and the date in `app/services/system/legal.ts`
   - `CLAUDE.md` only for what every task needs
5. Commit only when asked. The subject says what the app or code does now, in plain words ("Read the accounts page in seven queries"); the body says why.
