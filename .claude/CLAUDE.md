# Veterinary Clinic — Claude Code project instructions

Repository-wide instructions for every Claude session in this repo. Path-specific guidelines live in [`rules/`](rules/README.md), subagents in [`agents/`](agents/README.md), skills in [`skills/`](skills/README.md). Requirements: [`TASK.md`](../TASK.md). Implementation plan: `context/PLAN.md` (mirrored in `.claude/context/PLAN.md`).

## Project at a glance

| | |
|---|---|
| **Application** | Web app for a veterinary clinic: owners, pets, appointments with an enforced state machine, line items, payments and refunds, prescriptions, attachments, audit log, search |
| **Stack** | Next.js 16 (App Router) · TypeScript `~6.0.x` (do not upgrade, TASK § 6.1) · MongoDB + Mongoose 9 · Zod 4 · TanStack Query · shadcn.io/ui components (Base UI, Tailwind CSS, lucide-react) · Vitest · Playwright |
| **Source of truth** | `TASK.md` → `context/PLAN.md` → `context/PLAN_REVIEW.md` (verdict) → `.claude/context/PROGRESS.md` (what really exists) |
| **Roles** | Administrator / Reception, Veterinarian, Pet Owner (RBAC enforced on the server) |
| **Phase** | Specification, plan and plan review are done; implementation proceeds increment by increment from `PLAN.md` |

---

## Agent Behaviour

- **Understand intent first.** Before generating code, confirm what the user is trying to achieve. A precise small change beats an impressive large one that misses the point.
- **Minimise blast radius.** Propose the smallest change that satisfies the requirement. Do not refactor surrounding code unless explicitly asked.
- **Respect existing conventions.** Match the style, naming, and structure already present in the file or module being modified. Consistency across a codebase is more valuable than local perfection.
- **Make changes traceable.** If a decision has trade-offs, state them. If an assumption was made, surface it. Leave the developer in control.
- **Validate before suggesting.** Check for nulls, unhandled edge cases, missing error paths, and concurrent-access issues before presenting a solution.
- **Tests accompany changes.** Every behavioural change to production code should be paired with a corresponding test change — new, updated, or explicitly justified as not needed.
- **`TASK.md` is the source of truth.** Never change a requirement silently: if the spec and the plan or the code disagree, surface the conflict and let the user decide.
- **Work one increment at a time.** Take the next `pending` increment of `PLAN.md` whose dependencies are `completed`; do not start work that belongs to another increment. Update `.claude/context/PROGRESS.md` with what was actually built. Run an increment with `/implement-increment N` (the `implementation` agent); it is the only role that changes an increment's `Status` line.
- **Read the docs of this Next.js before using it.** Next.js 16 differs from older versions (async `params`, `proxy.ts`, `instrumentation.ts`). Read the relevant guide in `node_modules/next/dist/docs/` first. Leave the generated block in `AGENTS.md` untouched.
- **Secrets stay out of the repo.** `.env*` is git-ignored (only `.env.example` is tracked, with names and no values). `SHADCNIO_TOKEN` is a developer-only secret for the shadcn CLI (TASK § 6.1).

---

## Architecture Principles

- Organise code in **clearly defined, loosely coupled layers** with dependencies that flow in one direction only: Route Handler → Service → Mongoose model. `src/shared/**` may be imported by client and server; client code never imports `src/server/**`.
- Keep the **domain / business logic layer** free of infrastructure concerns. The state machine (`src/server/state-machine/`) and the total calculation are pure and testable without a database.
- Express cross-cutting concerns declaratively and uniformly — `withApi({ auth })` for authentication and error mapping, Zod at every boundary, one RBAC policy module, one HTTP status matrix (TASK § 5.4) — not ad hoc inside business logic.
- Prefer **explicit over implicit** at every level: explicit dependencies, explicit contracts, explicit error classes, money as integer minor units, dates in UTC, status constants instead of string literals.
- Design for **operability from day one**: a health check that pings the database, structured logs without secrets, indexes created at start-up.
- Achieve **atomicity without multi-document transactions** (standalone MongoDB): single-document atomic writes with an embedded audit outbox and idempotent follow-up steps (TASK § 4.4 rules 2, 9, 10, 14). Never "write, then compensate".

---

## Quality Standards

| Dimension | Expectation |
|-----------|-------------|
| **Correctness** | All edge cases, error paths and boundary conditions are handled and tested: every state-machine edge, the financial invariants, every row of the § 5.4 status matrix |
| **Readability** | Code reads like well-written prose — intent is clear without needing comments to explain *what* |
| **Testability** | Every unit of business logic can be tested in isolation without infrastructure; integration tests use a real MongoDB, E2E tests the real app — no API mocking |
| **Safety** | No unvalidated external input reaches business logic or persistence; authorisation is enforced on the server; Pet Owner responses use allow-list views; no sensitive data logged or exposed |
| **Resilience** | Concurrent updates are detected (compare-and-set on `status`/`version`); a failure between two steps never leaves a status change without its audit record |
| **Performance** | Resource usage (connections, memory, I/O) is conscious and bounded: one cached Mongoose connection, paginated lists, upload limits |

---

## Development Workflow

```bash
# Verify everything passes before opening a pull request
npm run lint && npm run typecheck && npm test && npm run test:integration && npm run build && npm run test:e2e

# Fast feedback loop during development
npm test

# Real MongoDB without Docker (first run downloads the mongod binary)
npm run db:mem

# Demo data (refuses databases not ending in _dev, _test or _e2e)
npm run seed

# Coverage (merged unit + integration, threshold 80% on src/server and src/shared;
# the threshold is enforced from Increment 43, until then the report only has to run)
npm run test:coverage
```

`test:integration` and `test:e2e` need a reachable MongoDB (`db:up` with Docker or `db:mem`) at the URIs of `.env.example`: `vetclinic_test` for integration tests, `vetclinic_e2e` for E2E. Do not run them against any other database.

| Command | Available since |
|---------|-----------------|
| `npm run dev`, `build`, `start`, `test:e2e` (health smoke test) | skeleton |
| `lint`, `typecheck`, `test`, `test:integration`, `test:coverage` | Increment 1 |
| `db:up`, `db:down`, `db:mem` | Increment 2 |
| `seed` | Increment 27 |
| `test:e2e` against `vetclinic_e2e`, `test:e2e:mem` | Increment 29 |

A command that is not available yet is a plan item, not an error: do not invent the script, implement the increment that introduces it.

---

## Planning workflow

| Step | How | Result |
|------|-----|--------|
| Plan | `/start-planning` (skill; checks `TASK.md`, launches the `planner` agent, Mode 1) | `context/PLAN.md` + `.claude/context/PLAN.md`, `PROGRESS.md` |
| Review | `/plan-review` (evaluator skill) | `context/PLAN_REVIEW.md` + mirror; verdict `READY`, `READY WITH MINOR CHANGES` or `REVISE BEFORE IMPLEMENTATION` |
| Revise | `/start-planning` → `planner` Mode 4 when the verdict is not `READY` | updated plan, changelog row, `PROGRESS.md` entry |
| Implement | `/implement-increment N` (command, user-invoked only; checks that increment `N` is `pending` and its `Depends on` are `completed`, then launches the `implementation` agent) | code, tests, `PROGRESS.md`, `Status: completed` in both plan copies |
| Validate | `planner` Mode 2 after an increment; Mode 3 after three failed attempts | plan drift fixed or increment re-scoped |

Agents, skills and commands are read when a session starts: after adding or changing one, restart the session before invoking it.
