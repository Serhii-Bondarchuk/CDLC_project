---
paths:
  - "src/shared/**/*.ts"
---

# Shared code (client and server)

- Everything in `src/shared/**` is importable by both client and server code, so it must not import `src/server/**`, Mongoose, Node-only modules or environment variables.
- **Zod 4 schemas** live in `src/shared/schemas/` and are the single definition of a payload: forms validate with them on the client, Route Handlers on the server. Use strict objects so that unknown and client-supplied computed fields are rejected; check ObjectId formats.
- Keep schemas, enums, status constants (`appointment-status.ts`), money helpers (`money.ts`, `parseMoney`, `formatMoney`), `calculateTotal()` and `normalizePhone()` here — pure functions with unit tests.
- Money is an integer in minor units; never use floating-point arithmetic for amounts.
- Status constants are facts about statuses (terminal, editable, payable), not transition rules; transitions stay in `src/server/state-machine/`.
