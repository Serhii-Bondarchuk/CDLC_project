---
paths:
  - "src/app/api/**/*.ts"
  - "src/server/services/**/*.ts"
  - "src/server/http/**/*.ts"
  - "src/server/auth/**/*.ts"
  - "src/server/storage/**/*.ts"
---

# API routes, services and authorisation

- **Thin handlers.** `withApi({ auth })` (the auth mode is explicit, there is no default) → role-level check → parse params, query and body with the shared Zod schema → call one service function → return. Business rules live in services, never in handlers.
- **One status order** (TASK § 5.4): 401 (no valid session of an active user and active linked employee) → 403 role-level permission, before the resource is loaded → 400 validation → 404 missing or out of scope (identical body, never 403 for scope) → 403 action-specific permission → 400 state-dependent input (blank `reason`) → 409 state and business rules. Transition endpoint precedence: no edge 409 → role not allowed 403 → missing reason 400 → data guard 409 → compare-and-set failure 409.
- **Errors** are `AppError` subclasses mapped to RFC 9457 `application/problem+json` (`errors: { field: string[] }` for 400). 405 for writes on `/api/audit-log`, 413 / 415 for uploads, 503 for health with the database down. A 500 never leaks internals.
- **Strict inputs.** Reject client-supplied computed fields (`total`, `unitPrice`, `lineTotal`, `status`, `ownerId`, `paidAmount`) with strict schemas; validate ids as ObjectId.
- **Allow-list views.** Pet Owner responses are built by view mappers that list the fields they expose; never return raw documents. Resolve names instead of ids (doctor, admin, recorder).
- **Scope comes from the actor**, never from client input: `actor.ownerId`, `actor.employeeId`. Use the scoped fetch (`getForActor`) for every sub-resource.
- **Lists** return `{ items, total, page, pageSize }`.
- **Next.js 16:** `params` is a `Promise` (await it, use the `RouteContext` helper); `cookies()` and `headers()` are async. Read `node_modules/next/dist/docs/app` before using an API you have not used in this repo.
- **Every handler change ships with an integration test** on a real MongoDB covering the matching rows of the § 5.4 matrix and the § 2 role matrix.
