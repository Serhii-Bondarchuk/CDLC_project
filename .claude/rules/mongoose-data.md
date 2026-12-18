---
paths:
  - "src/server/models/**/*.ts"
  - "src/server/db/**/*.ts"
  - "src/server/seed/**/*.ts"
  - "src/server/env.ts"
  - "src/instrumentation.ts"
  - "scripts/**/*.ts"
---

# MongoDB, Mongoose and seed data

- **One cached connection** on `globalThis` (no new connection per request or hot reload). Environment comes from the Zod-validated `src/server/env.ts`.
- **Register every model** in `src/server/db/models.ts`. All DB-2 indexes are created at application start-up (`src/instrumentation.ts` `register()` → `Model.init()` for the registered models). `syncIndexes()` drops indexes that are not in the schema — use it only in tests and the seed, never in the running app.
- **Soft delete** (`deletedAt`) for owners and pets; default queries exclude deleted records; historical appointments resolve names through `getIncludingDeleted`. The unique chip index is partial over the mirrored boolean `isDeleted: false` plus `chipNumber: { $type: 'string' }`; unset chip numbers are absent, never empty strings.
- **Appointment** uses `versionKey: false` and its own `version`; every state-changing write is a compare-and-set. No multi-document transactions — a standalone MongoDB must be enough.
- **Read paths** use `.lean()` and map `_id` and dates to strings at the boundary. Dates are UTC.
- **Money** fields are integers in minor units; schema validation mirrors the Zod rules.
- **Seed and test helpers** refuse databases whose name does not end in `_dev`, `_test` or `_e2e`, and refuse `NODE_ENV=production`. The seed writes statuses directly (allow-listed in the architecture test) and is idempotent.
- **Mongoose 9 and Zod 4 differ from older documentation** — verify an option or API against the installed version (`node_modules`) before relying on it.
