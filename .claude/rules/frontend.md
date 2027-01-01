---
paths:
  - 'inertia/**'
  - 'shared/**'
  - 'resources/views/**'
---

# Screens

- Every page works at 375, 768 and 1280 px, in light and dark, without sideways scrolling or console errors.
- Show figures as the server sends them. Format with `<Money>` or `taka`, and take amounts with `<MoneyInput>`.
- Look in `components/fields/`, `components/` and `lib/` before writing a form piece or dialog. `docs/guide/account-access.md` lists those for money.
- Never show an account's name by itself: use `useAccountNames`. Choose dates with `date_picker.vue` and the server's `today`.
- The Content-Security-Policy refuses inline handlers, `style="..."` in HTML strings and other sites. Check a new script or style in a production build.
- Only `#shared/*` is shared with the server, and it imports nothing from outside itself.
