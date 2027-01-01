---
paths:
  - 'start/routes.ts'
  - 'app/controllers/**'
  - 'app/validators/**'
  - 'app/middleware/**'
  - 'app/transformers/**'
---

# Routes and controllers

- A controller reads the request, calls one function and answers. Get the person and household with `memberOf(ctx)`.
- Every new route needs a case in `tests/functional/isolation.spec.ts` and, if signed in, `tests/functional/privacy.spec.ts`. Use the `add-route` skill.
- A refusal goes back to the form by itself. A button without a form uses `toastRefusal`.
- Check ids from outside with `isId` or `safeId`. Ignore bad values in a query string.
- Send models through transformers, and leave private figures out here, not on the screen.
- Files are only taken with `middleware.entryUploads()`.
